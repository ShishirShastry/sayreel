// Records the picture of a screen or window without the pointer. See ../PROTOCOL.md.
// One file, no packages: build.sh compiles it with xcrun swiftc. Needs macOS 13.
import AVFoundation
import CoreAudio
import CoreGraphics
import CoreMedia
import CoreVideo
import Foundation
import ScreenCaptureKit
import VideoToolbox

// ---------- Messages ----------

/// The app may be gone. The file still has to be finished then, so a closed pipe is no error.
func say(_ message: [String: Any]) {
    guard var data = try? JSONSerialization.data(withJSONObject: message, options: [.sortedKeys]) else { return }
    data.append(10)
    data.withUnsafeBytes { (bytes: UnsafeRawBufferPointer) in
        guard let start = bytes.baseAddress else { return }
        var sent = 0
        while sent < bytes.count {
            let n = Darwin.write(1, start + sent, bytes.count - sent)
            if n < 0 && errno == EINTR { continue }
            if n <= 0 { return }
            sent += n
        }
    }
}

func log(_ text: String) {
    if let data = (text + "\n").data(using: .utf8) {
        data.withUnsafeBytes { (bytes: UnsafeRawBufferPointer) in _ = Darwin.write(2, bytes.baseAddress, bytes.count) }
    }
}

struct Failure: Error {
    let code: String
    let message: String
}

func fail(_ code: String, _ message: String) -> Never {
    say(["type": "error", "code": code, "message": message])
    exit(1)
}

/// -3801 is SCStreamError.userDeclined
func captureFailure(_ error: Error) -> Failure {
    let e = error as NSError
    let refused = e.code == -3801 || !CGPreflightScreenCaptureAccess()
    return Failure(code: refused ? "permission" : "capture", message: "\(e.localizedDescription) (\(e.domain) \(e.code))")
}

// ---------- Time ----------

/// Seconds of the clock that captured frames are stamped with
func now() -> Double { CMTimeGetSeconds(CMClockGetTime(CMClockGetHostTimeClock())) }
/// Milliseconds since 1970, like Date.now()
func wall() -> Double { Date().timeIntervalSince1970 * 1000 }

/// Recorded time: seconds since the start with the pauses taken out. The same rules as src/main/recorder/timeline.ts.
struct Timeline {
    private var parts: [(from: Double, to: Double, base: Double)] = []
    var started: Bool { !parts.isEmpty }
    var running: Bool { parts.last?.to == Double.infinity }

    mutating func resume(_ at: Double) {
        if running { return }
        let base = elapsed(at)
        parts.append((from: max(at, parts.last?.to ?? at), to: Double.infinity, base: base))
    }
    mutating func pause(_ at: Double) {
        guard running, let last = parts.last else { return }
        parts[parts.count - 1].to = max(at, last.from)
    }
    func elapsed(_ at: Double) -> Double {
        guard let last = parts.last else { return 0 }
        return last.base + max(0, min(at, last.to) - last.from)
    }
    /// Recorded time of a moment, or nil when nothing was being recorded then
    func at(_ moment: Double) -> Double? {
        for p in parts.reversed() where moment >= p.from {
            return moment < p.to ? p.base + moment - p.from : nil
        }
        return nil
    }
}

// ---------- Arguments ----------

struct Options {
    var display: CGDirectDisplayID?
    var window: CGWindowID?
    var fps = 60
    var output = ""
    var wait = false
    var list = false
    var excludePid: pid_t?
}

func readOptions() throws -> Options {
    var o = Options()
    let args = Array(CommandLine.arguments.dropFirst())
    var i = 0
    func value() throws -> String {
        i += 1
        guard i < args.count else { throw Failure(code: "arguments", message: "\(args[i - 1]) needs a value") }
        return args[i]
    }
    func number(_ text: String) throws -> UInt32 {
        guard let n = UInt32(text) else { throw Failure(code: "arguments", message: "\(text) is not a number") }
        return n
    }
    while i < args.count {
        switch args[i] {
        case "--display": o.display = try number(try value())
        case "--window": o.window = try number(try value())
        case "--fps": o.fps = Int(try number(try value()))
        case "--output": o.output = try value()
        case "--wait": o.wait = true
        case "--list": o.list = true
        case "--exclude-pid": o.excludePid = pid_t(bitPattern: try number(try value()))
        default: throw Failure(code: "arguments", message: "Unknown argument \(args[i])")
        }
        i += 1
    }
    if o.list { return o }
    guard (o.display == nil) != (o.window == nil) else { throw Failure(code: "arguments", message: "Give one of --display and --window") }
    guard !o.output.isEmpty else { throw Failure(code: "arguments", message: "--output is missing") }
    guard (1...120).contains(o.fps) else { throw Failure(code: "arguments", message: "--fps must be 1 to 120") }
    return o
}

// ---------- List ----------

func printList(_ content: SCShareableContent, without pid: pid_t?) {
    func box(_ r: CGRect) -> [String: Any] {
        ["x": Double(r.origin.x), "y": Double(r.origin.y), "width": Double(r.width), "height": Double(r.height)]
    }
    let displays: [[String: Any]] = content.displays.map { d in
        var entry = box(d.frame)
        entry["id"] = Int(d.displayID)
        return entry
    }
    var windows: [[String: Any]] = []
    for w in content.windows {
        // Layer 0 holds ordinary windows; menus, the Dock and the like are on others.
        guard w.windowLayer == 0, let app = w.owningApplication, app.processID != pid else { continue }
        guard let title = w.title, !title.isEmpty, w.frame.width >= 40, w.frame.height >= 40 else { continue }
        windows.append(["id": Int(w.windowID), "title": title, "app": app.applicationName, "pid": Int(app.processID), "bounds": box(w.frame)])
    }
    say(["type": "list", "displays": displays, "windows": windows])
}

// ---------- Recording ----------

func even(_ n: Int) -> Int { max(2, n / 2 * 2) }

/// Everything here runs on `queue`.
final class Recorder: NSObject, SCStreamOutput, SCStreamDelegate, @unchecked Sendable {
    let queue = DispatchQueue(label: "screen-capture", qos: .userInteractive)
    private let o: Options
    private var capture: SCStream?
    private var configuration = SCStreamConfiguration()
    private var writer: AVAssetWriter?
    private var input: AVAssetWriterInput?
    private var adaptor: AVAssetWriterInputPixelBufferAdaptor?
    private var transfer: VTPixelTransferSession?
    private var timer: DispatchSourceTimer?
    private var timeline = Timeline()
    /// The newest picture, ready for the encoder
    private var picture: CVPixelBuffer?
    private var last = -1.0
    /// A newer picture than the last written one is waiting
    private var fresh = false
    private var told = false
    private var ending = false
    private var width = 0
    private var height = 0
    /// Points to pixels
    private var scale = 1.0
    private var began = 0.0
    private var checked = 0.0
    private var step: Double { 1 / Double(o.fps) }

    init(_ options: Options) { o = options }

    func open(_ content: SCShareableContent) throws {
        let filter: SCContentFilter
        var pixels: (Int, Int)
        if let id = o.window {
            guard let window = content.windows.first(where: { $0.windowID == id }) else {
                throw Failure(code: "not-found", message: "The window is not open any more")
            }
            filter = SCContentFilter(desktopIndependentWindow: window)
            scale = Recorder.scale(of: content.displays, at: window.frame)
            if #available(macOS 14.0, *) { scale = Double(filter.pointPixelScale) }
            pixels = (Int((Double(window.frame.width) * scale).rounded()), Int((Double(window.frame.height) * scale).rounded()))
        } else {
            guard let display = content.displays.first(where: { $0.displayID == o.display }) else {
                throw Failure(code: "not-found", message: "The screen was not found")
            }
            let ours = content.applications.filter { $0.processID == o.excludePid }
            filter = SCContentFilter(display: display, excludingApplications: ours, exceptingWindows: [])
            scale = Recorder.scale(of: display)
            if #available(macOS 14.0, *) { scale = Double(filter.pointPixelScale) }
            pixels = (Int((Double(display.width) * scale).rounded()), Int((Double(display.height) * scale).rounded()))
        }
        pixels = (max(2, pixels.0), max(2, pixels.1))

        let c = configuration
        c.width = pixels.0
        c.height = pixels.1
        c.showsCursor = false
        c.minimumFrameInterval = CMTime(value: 1, timescale: CMTimeScale(o.fps))
        c.queueDepth = 6
        c.pixelFormat = kCVPixelFormatType_32BGRA
        c.colorSpaceName = CGColorSpace.sRGB
        c.scalesToFit = true
        if #available(macOS 14.0, *) {
            c.captureResolution = .best
            c.ignoreShadowsSingleWindow = true
            c.preservesAspectRatio = true
        }
        let s = SCStream(filter: filter, configuration: c, delegate: self)
        try s.addStreamOutput(self, type: .screen, sampleHandlerQueue: queue)
        capture = s
        began = now()
        s.startCapture { error in
            guard let error = error else { return }
            let f = captureFailure(error)
            self.queue.async { self.abort(f.code, f.message) }
        }
        let t = DispatchSource.makeTimerSource(queue: queue)
        t.schedule(deadline: .now() + 0.05, repeating: 0.02, leeway: .milliseconds(5))
        t.setEventHandler { [weak self] in self?.beat() }
        t.resume()
        timer = t
    }

    private static func scale(of display: SCDisplay) -> Double {
        guard let mode = CGDisplayCopyDisplayMode(display.displayID), mode.width > 0 else { return 1 }
        return Double(mode.pixelWidth) / Double(mode.width)
    }
    private static func scale(of displays: [SCDisplay], at box: CGRect) -> Double {
        let area = { (d: SCDisplay) -> CGFloat in
            let r = d.frame.intersection(box)
            return r.isNull ? 0 : r.width * r.height
        }
        guard let display = displays.max(by: { area($0) < area($1) }) else { return 1 }
        return scale(of: display)
    }

    // ---------- Pictures ----------

    func stream(_ stream: SCStream, didOutputSampleBuffer sampleBuffer: CMSampleBuffer, of type: SCStreamOutputType) {
        guard type == .screen, !ending, sampleBuffer.isValid else { return }
        // "idle" frames carry no picture: nothing has changed.
        guard let all = CMSampleBufferGetSampleAttachmentsArray(sampleBuffer, createIfNecessary: false) as? [[SCStreamFrameInfo: Any]],
              let raw = all.first?[SCStreamFrameInfo.status] as? Int, SCFrameStatus(rawValue: raw) == .complete,
              let source = CMSampleBufferGetImageBuffer(sampleBuffer) else { return }
        do {
            if writer == nil { try openWriter(CVPixelBufferGetWidth(source), CVPixelBufferGetHeight(source)) }
            guard let made = try convert(source) else { return }
            let isFirst = picture == nil
            picture = made
            if isFirst {
                say(["type": "ready", "width": width, "height": height, "codec": codec])
                if !o.wait { resume(now()) }
                return
            }
            if let t = timeline.at(CMTimeGetSeconds(CMSampleBufferGetPresentationTimeStamp(sampleBuffer))) {
                try write(t, always: false)
            } else {
                fresh = true
            }
        } catch {
            let f = (error as? Failure) ?? Failure(code: "capture", message: error.localizedDescription)
            abort(f.code, f.message)
        }
    }

    private var codec = "avc"

    /// The real size in H.264; HEVC for pictures that H.264 encoders can't hold; then a smaller H.264 picture.
    private func openWriter(_ w: Int, _ h: Int) throws {
        let small = min(1, 3840 / Double(w), 2160 / Double(h))
        var tries: [(String, Int, Int)] = []
        if w <= 4096 && h <= 2304 { tries.append(("avc", even(w), even(h))) }
        tries.append(("hevc", even(w), even(h)))
        if small < 1 { tries.append(("avc", even(Int(Double(w) * small)), even(Int(Double(h) * small)))) }
        var problem: Error?
        for (name, tw, th) in tries {
            do {
                try start(name, tw, th)
                codec = name
                width = tw
                height = th
                return
            } catch {
                log("\(name) \(tw)x\(th): \(error)")
                if problem == nil { problem = error }
                try? FileManager.default.removeItem(atPath: o.output)
            }
        }
        throw Failure(code: "encoder", message: problem.map { "\($0)" } ?? "No encoder")
    }

    private func start(_ name: String, _ w: Int, _ h: Int) throws {
        let writer = try AVAssetWriter(outputURL: URL(fileURLWithPath: o.output), fileType: .mp4)
        // In small pieces, so that the file can be read after a crash
        writer.movieFragmentInterval = CMTime(value: 1, timescale: 1)
        // The same as in capture/codec.ts: enough to keep small text sharp
        let bitrate = min(80e6, max(6e6, Double(w) * Double(h) * Double(o.fps) * 0.1))
        var compression: [String: Any] = [
            AVVideoAverageBitRateKey: Int(bitrate),
            AVVideoExpectedSourceFrameRateKey: o.fps,
            AVVideoMaxKeyFrameIntervalDurationKey: 1,
            AVVideoAllowFrameReorderingKey: false
        ]
        if name == "avc" { compression[AVVideoProfileLevelKey] = AVVideoProfileLevelH264HighAutoLevel }
        let settings: [String: Any] = [
            AVVideoCodecKey: name == "avc" ? AVVideoCodecType.h264.rawValue : AVVideoCodecType.hevc.rawValue,
            AVVideoWidthKey: w,
            AVVideoHeightKey: h,
            AVVideoColorPropertiesKey: [
                AVVideoColorPrimariesKey: AVVideoColorPrimaries_ITU_R_709_2,
                AVVideoTransferFunctionKey: AVVideoTransferFunction_ITU_R_709_2,
                AVVideoYCbCrMatrixKey: AVVideoYCbCrMatrix_ITU_R_709_2
            ],
            AVVideoCompressionPropertiesKey: compression
        ]
        guard writer.canApply(outputSettings: settings, forMediaType: .video) else {
            throw Failure(code: "encoder", message: "This Mac can't make a video of this size")
        }
        let input = AVAssetWriterInput(mediaType: .video, outputSettings: settings)
        input.expectsMediaDataInRealTime = true
        let adaptor = AVAssetWriterInputPixelBufferAdaptor(assetWriterInput: input, sourcePixelBufferAttributes: [
            kCVPixelBufferPixelFormatTypeKey as String: Int(kCVPixelFormatType_420YpCbCr8BiPlanarVideoRange),
            kCVPixelBufferWidthKey as String: w,
            kCVPixelBufferHeightKey as String: h,
            kCVPixelBufferIOSurfacePropertiesKey as String: [String: Any]()
        ])
        guard writer.canAdd(input) else { throw Failure(code: "encoder", message: "The video track was refused") }
        writer.add(input)
        guard writer.startWriting() else {
            throw Failure(code: "encoder", message: writer.error.map { "\($0)" } ?? "Writing did not start")
        }
        writer.startSession(atSourceTime: .zero)
        self.writer = writer
        self.input = input
        self.adaptor = adaptor
    }

    /// BT.709 colours with limited range, in the size of the video. Also frees the capture's own buffer at once.
    private func convert(_ source: CVPixelBuffer) throws -> CVPixelBuffer? {
        if transfer == nil {
            var made: VTPixelTransferSession?
            VTPixelTransferSessionCreate(allocator: kCFAllocatorDefault, pixelTransferSessionOut: &made)
            guard let session = made else { throw Failure(code: "encoder", message: "Colours can't be converted") }
            VTSessionSetProperty(session, key: kVTPixelTransferPropertyKey_DestinationYCbCrMatrix, value: kCVImageBufferYCbCrMatrix_ITU_R_709_2)
            VTSessionSetProperty(session, key: kVTPixelTransferPropertyKey_RealTime, value: kCFBooleanTrue)
            transfer = session
        }
        guard let transfer = transfer, let pool = adaptor?.pixelBufferPool else { return nil }
        var created: CVPixelBuffer?
        CVPixelBufferPoolCreatePixelBuffer(kCFAllocatorDefault, pool, &created)
        guard let target = created else { return nil }

        let (w, h) = (CVPixelBufferGetWidth(source), CVPixelBufferGetHeight(source))
        let isOneOver = (w != width || h != height) && w >= width && h >= height && w - width <= 1 && h - height <= 1
        if isOneOver {
            // One row or column too many: cut it off, because scaling by a pixel would blur everything.
            let aperture: [String: Any] = [
                kCVImageBufferCleanApertureWidthKey as String: width,
                kCVImageBufferCleanApertureHeightKey as String: height,
                kCVImageBufferCleanApertureHorizontalOffsetKey as String: Double(width - w) / 2,
                kCVImageBufferCleanApertureVerticalOffsetKey as String: Double(height - h) / 2
            ]
            CVBufferSetAttachment(source, kCVImageBufferCleanApertureKey, aperture as CFDictionary, .shouldPropagate)
        }
        // A window that changed its size is fitted in, with bars on the sides. The app places the pointer the same way.
        VTSessionSetProperty(transfer, key: kVTPixelTransferPropertyKey_ScalingMode,
                             value: isOneOver ? kVTScalingMode_CropSourceToCleanAperture : kVTScalingMode_Letterbox)
        guard VTPixelTransferSessionTransferImage(transfer, from: source, to: target) == noErr else { return nil }
        CVBufferRemoveAttachment(target, kCVImageBufferCleanApertureKey)
        CVBufferSetAttachment(target, kCVImageBufferColorPrimariesKey, kCVImageBufferColorPrimaries_ITU_R_709_2, .shouldPropagate)
        CVBufferSetAttachment(target, kCVImageBufferTransferFunctionKey, kCVImageBufferTransferFunction_ITU_R_709_2, .shouldPropagate)
        CVBufferSetAttachment(target, kCVImageBufferYCbCrMatrixKey, kCVImageBufferYCbCrMatrix_ITU_R_709_2, .shouldPropagate)
        return target
    }

    /// Writes the newest picture at recorded time t
    private func write(_ t: Double, always: Bool) throws {
        guard let picture = picture, let input = input, let adaptor = adaptor, t > last else { return }
        // Screens faster than the chosen rate. The picture is not lost: it is written a moment later if no other comes.
        if (!always && t - last < step * 0.6) || !input.isReadyForMoreMediaData {
            fresh = true
            return
        }
        guard adaptor.append(picture, withPresentationTime: CMTime(seconds: t, preferredTimescale: 90_000)) else {
            throw writeFailure()
        }
        last = t
        fresh = false
    }

    private func writeFailure() -> Failure {
        let e = writer?.error as NSError?
        let full = e?.code == AVError.Code.diskFull.rawValue
        return Failure(code: "write", message: full ? "The disk is full" : "The video could not be written: \(e.map { "\($0)" } ?? "unknown")")
    }

    // ---------- Commands ----------

    func command(_ line: String) {
        let words = line.split(whereSeparator: { $0 == " " || $0 == "\t" || $0 == "\r" })
        guard let name = words.first else { return }
        let moment = words.count > 1 ? Double(words[1]) : nil
        let at = moment.map { now() - (wall() - $0) / 1000 } ?? now()
        switch name {
        case "resume": resume(at)
        case "pause": timeline.pause(at)
        case "stop": finish(at, "command")
        default: break
        }
    }

    private func resume(_ at: Double) {
        if picture == nil || ending || timeline.running { return }
        timeline.resume(at)
        do {
            // A still screen sends nothing, so start with the picture that is there.
            try write(timeline.elapsed(at), always: true)
        } catch {
            let f = (error as? Failure) ?? writeFailure()
            return abort(f.code, f.message)
        }
        if !told {
            told = true
            say(["type": "started", "startedAt": (wall() - (now() - at) * 1000).rounded(), "width": width, "height": height])
        }
    }

    /// Runs often: a still screen sends no frames, but the file has to keep growing.
    private func beat() {
        if ending { return }
        let moment = now()
        if picture == nil {
            if moment - began > 6 { abort("no-picture", "No picture arrived") }
            return
        }
        if o.window != nil && moment - checked > 0.25 {
            checked = moment
            followWindow()
            if ending { return }
        }
        guard let t = timeline.at(moment) else { return }
        if t - last > 0.85 || (fresh && t - last >= step * 0.9) {
            do { try write(t, always: true) } catch {
                let f = (error as? Failure) ?? writeFailure()
                abort(f.code, f.message)
            }
        }
    }

    /// Notices a closed window, and asks for pictures in the new size when the window changed its own.
    private func followWindow() {
        guard let id = o.window else { return }
        let found = CGWindowListCopyWindowInfo([.optionIncludingWindow], id) as? [[String: Any]]
        guard let info = found?.first else { return finish(now(), "closed") }
        guard let dictionary = info[kCGWindowBounds as String] as? NSDictionary,
              let box = CGRect(dictionaryRepresentation: dictionary as CFDictionary) else { return }
        let w = max(2, Int((Double(box.width) * scale).rounded()))
        let h = max(2, Int((Double(box.height) * scale).rounded()))
        if w == configuration.width && h == configuration.height { return }
        configuration.width = w
        configuration.height = h
        capture?.updateConfiguration(configuration) { error in
            if let error = error { log("The new window size was refused: \(error)") }
        }
    }

    // ---------- End ----------

    func stream(_ stream: SCStream, didStopWithError error: Error) {
        let f = captureFailure(error)
        queue.async {
            if self.ending { return }
            if self.timeline.started {
                log("Capture ended: \(f.message)")
                self.finish(now(), "closed")
            } else {
                self.abort(f.code, f.message)
            }
        }
    }

    func finish(_ at: Double, _ reason: String) {
        if ending { return }
        ending = true
        timer?.cancel()
        timeline.pause(at)
        guard timeline.started, let writer = writer, let input = input else {
            self.writer?.cancelWriting()
            say(["type": "stopped", "duration": 0, "reason": reason])
            exit(0)
        }
        // The last picture lasts until the end.
        let duration = max(timeline.elapsed(at), last + 0.001)
        do {
            try write(max(duration - step, last + 0.0005), always: true)
        } catch {
            log("The last picture is missing: \(error)")
        }
        capture?.stopCapture { _ in }
        guard writer.status == .writing else {
            let f = writeFailure()
            fail(f.code, f.message)
        }
        writer.endSession(atSourceTime: CMTime(seconds: duration, preferredTimescale: 90_000))
        input.markAsFinished()
        writer.finishWriting {
            if writer.status == .completed {
                say(["type": "stopped", "duration": duration, "reason": reason])
                exit(0)
            }
            let f = self.writeFailure()
            fail(f.code, f.message)
        }
    }

    /// Ends with an error. What was written so far stays readable.
    private func abort(_ code: String, _ message: String) {
        if ending { return }
        ending = true
        fail(code, message)
    }
}

// ---------- Who uses the microphone ----------

/// One line for each program that records sound right now. Needs no permission, and no sound is read.
func listMicrophoneUsers() {
    guard #available(macOS 14.4, *) else { fail("unsupported", "Needs macOS 14.4") }
    func address(_ selector: AudioObjectPropertySelector) -> AudioObjectPropertyAddress {
        AudioObjectPropertyAddress(mSelector: selector, mScope: kAudioObjectPropertyScopeGlobal, mElement: kAudioObjectPropertyElementMain)
    }
    var list = address(kAudioHardwarePropertyProcessObjectList)
    var size: UInt32 = 0
    let system = AudioObjectID(kAudioObjectSystemObject)
    guard AudioObjectGetPropertyDataSize(system, &list, 0, nil, &size) == noErr else { fail("failed", "The list of programs could not be read") }
    var processes = [AudioObjectID](repeating: 0, count: Int(size) / MemoryLayout<AudioObjectID>.size)
    guard AudioObjectGetPropertyData(system, &list, 0, nil, &size, &processes) == noErr else { fail("failed", "The list of programs could not be read") }
    for process in processes.prefix(Int(size) / MemoryLayout<AudioObjectID>.size) {
        var running = address(kAudioProcessPropertyIsRunningInput)
        var on: UInt32 = 0
        var length = UInt32(MemoryLayout<UInt32>.size)
        guard AudioObjectGetPropertyData(process, &running, 0, nil, &length, &on) == noErr, on != 0 else { continue }
        var who = address(kAudioProcessPropertyPID)
        var pid: pid_t = 0
        length = UInt32(MemoryLayout<pid_t>.size)
        guard AudioObjectGetPropertyData(process, &who, 0, nil, &length, &pid) == noErr else { continue }
        var name = address(kAudioProcessPropertyBundleID)
        var bundle: Unmanaged<CFString>?
        length = UInt32(MemoryLayout<Unmanaged<CFString>?>.size)
        _ = withUnsafeMutablePointer(to: &bundle) { AudioObjectGetPropertyData(process, &name, 0, nil, &length, $0) }
        say(["type": "microphone", "pid": Int(pid), "bundle": (bundle?.takeRetainedValue() as String?) ?? ""])
    }
}

// ---------- Start ----------

signal(SIGPIPE, SIG_IGN)

if CommandLine.arguments.dropFirst() == ["--microphone-users"] {
    listMicrophoneUsers()
    exit(0)
}
// Connects to the window server. Without it, ScreenCaptureKit can stop a command-line program with an assertion.
_ = CGMainDisplayID()

let options: Options
do {
    options = try readOptions()
} catch {
    let f = (error as? Failure) ?? Failure(code: "arguments", message: "\(error)")
    fail(f.code, f.message)
}
let recorder = Recorder(options)

Task {
    do {
        // Hidden windows too, so that our own app is found while its windows are hidden.
        let content = try await SCShareableContent.excludingDesktopWindows(false, onScreenWindowsOnly: options.list)
        if options.list {
            printList(content, without: options.excludePid)
            exit(0)
        }
        recorder.queue.async {
            do {
                try recorder.open(content)
            } catch {
                let f = (error as? Failure) ?? captureFailure(error)
                fail(f.code, f.message)
            }
        }
    } catch {
        let f = captureFailure(error)
        fail(f.code, f.message)
    }
}

if !options.list {
    let reader = Thread {
        while let line = readLine() {
            recorder.queue.async { recorder.command(line) }
        }
        recorder.queue.async { recorder.finish(now(), "input-closed") }
    }
    reader.start()
}
dispatchMain()
