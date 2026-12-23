// Records the picture of a screen or window without the pointer. See ../PROTOCOL.md.
// One file, no packages: build.sh compiles it with xcrun swiftc. Needs macOS 13.
import AppKit
import AVFoundation
import CoreAudio
import CoreGraphics
import CoreMedia
import CoreVideo
import Foundation
import ImageIO
import ScreenCaptureKit
import VideoToolbox

// ---------- Messages ----------

/// False when nobody reads any more
@discardableResult
func writeAll(_ data: Data, to file: Int32) -> Bool {
    data.withUnsafeBytes { (bytes: UnsafeRawBufferPointer) -> Bool in
        guard let start = bytes.baseAddress else { return true }
        var sent = 0
        while sent < bytes.count {
            let n = Darwin.write(file, start + sent, bytes.count - sent)
            if n < 0 && errno == EINTR { continue }
            if n <= 0 { return false }
            sent += n
        }
        return true
    }
}

/// The app may be gone. The file still has to be finished then, so a closed pipe is no error.
func say(_ message: [String: Any], to file: Int32 = 1) {
    guard var data = try? JSONSerialization.data(withJSONObject: message, options: [.sortedKeys]) else { return }
    data.append(10)
    writeAll(data, to: file)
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
    // With --sound the output holds samples.
    say(["type": "error", "code": code, "message": message], to: CommandLine.arguments.contains("--sound") ? 2 : 1)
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

struct Size {
    var width: Int
    var height: Int

    /// The largest size inside `limit` with the same shape. Never larger than this one.
    func within(_ limit: Size?) -> Size {
        guard let limit = limit else { return self }
        let scale = min(1, Double(limit.width) / Double(width), Double(limit.height) / Double(height))
        return Size(width: max(1, Int((Double(width) * scale).rounded())), height: max(1, Int((Double(height) * scale).rounded())))
    }
}

struct Options {
    var display: CGDirectDisplayID?
    var window: CGWindowID?
    var fps = 60
    var output = ""
    var wait = false
    var list = false
    var still = false
    var sound = false
    var thumbnails: Size?
    var max: Size?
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
    /// <width>x<height>
    func size(_ text: String) throws -> Size {
        let parts = text.split(separator: "x").compactMap { Int($0) }
        guard parts.count == 2, parts[0] > 0, parts[1] > 0 else { throw Failure(code: "arguments", message: "\(text) is not <width>x<height>") }
        return Size(width: parts[0], height: parts[1])
    }
    while i < args.count {
        switch args[i] {
        case "--display": o.display = try number(try value())
        case "--window": o.window = try number(try value())
        case "--fps": o.fps = Int(try number(try value()))
        case "--output": o.output = try value()
        case "--wait": o.wait = true
        case "--list": o.list = true
        case "--still": o.still = true
        case "--sound": o.sound = true
        case "--thumbnails": o.thumbnails = try size(try value())
        case "--max": o.max = try size(try value())
        case "--exclude-pid": o.excludePid = pid_t(bitPattern: try number(try value()))
        default: throw Failure(code: "arguments", message: "Unknown argument \(args[i])")
        }
        i += 1
    }
    if o.list || o.sound { return o }
    guard (o.display == nil) != (o.window == nil) else { throw Failure(code: "arguments", message: "Give one of --display and --window") }
    guard !o.output.isEmpty else { throw Failure(code: "arguments", message: "--output is missing") }
    guard (1...120).contains(o.fps) else { throw Failure(code: "arguments", message: "--fps must be 1 to 120") }
    return o
}

// ---------- What to capture ----------

struct Target: @unchecked Sendable {
    let filter: SCContentFilter
    /// In pixels
    let size: Size
    /// Points to pixels
    let scale: Double

    init(_ display: SCDisplay, without apps: [SCRunningApplication]) {
        filter = SCContentFilter(display: display, excludingApplications: apps, exceptingWindows: [])
        scale = Target.exact(filter) ?? Target.scale(of: display)
        size = Target.pixels(Double(display.width), Double(display.height), scale)
    }

    init(_ window: SCWindow, on displays: [SCDisplay]) {
        filter = SCContentFilter(desktopIndependentWindow: window)
        scale = Target.exact(filter) ?? Target.scale(of: displays, at: window.frame)
        size = Target.pixels(Double(window.frame.width), Double(window.frame.height), scale)
    }

    static func find(_ o: Options, in content: SCShareableContent) throws -> Target {
        if let id = o.window {
            guard let window = content.windows.first(where: { $0.windowID == id }) else {
                throw Failure(code: "not-found", message: "The window is not open any more")
            }
            return Target(window, on: content.displays)
        }
        guard let display = content.displays.first(where: { $0.displayID == o.display }) else {
            throw Failure(code: "not-found", message: "The screen was not found")
        }
        return Target(display, without: content.applications.filter { $0.processID == o.excludePid })
    }

    /// The settings that all pictures share. The pointer is left out.
    static func configuration(_ size: Size) -> SCStreamConfiguration {
        let c = SCStreamConfiguration()
        c.width = size.width
        c.height = size.height
        c.showsCursor = false
        c.pixelFormat = kCVPixelFormatType_32BGRA
        c.colorSpaceName = CGColorSpace.sRGB
        c.scalesToFit = true
        if #available(macOS 14.0, *) {
            c.captureResolution = .best
            c.ignoreShadowsSingleWindow = true
            c.preservesAspectRatio = true
        }
        return c
    }

    private static func pixels(_ width: Double, _ height: Double, _ scale: Double) -> Size {
        Size(width: max(2, Int((width * scale).rounded())), height: max(2, Int((height * scale).rounded())))
    }
    private static func exact(_ filter: SCContentFilter) -> Double? {
        if #available(macOS 14.0, *) { return Double(filter.pointPixelScale) }
        return nil
    }
    static func scale(of display: SCDisplay) -> Double {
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
}

/// The picture of a frame. "idle" frames carry none: nothing has changed.
func completePicture(_ sampleBuffer: CMSampleBuffer) -> CVPixelBuffer? {
    guard let all = CMSampleBufferGetSampleAttachmentsArray(sampleBuffer, createIfNecessary: false) as? [[SCStreamFrameInfo: Any]],
          let raw = all.first?[SCStreamFrameInfo.status] as? Int, SCFrameStatus(rawValue: raw) == .complete else { return nil }
    return CMSampleBufferGetImageBuffer(sampleBuffer)
}

// ---------- Single pictures ----------

/// Takes one picture. Everything here runs on `queue`.
final class Shot: NSObject, SCStreamOutput, SCStreamDelegate, @unchecked Sendable {
    private let queue = DispatchQueue(label: "shot")
    private var stream: SCStream?
    private var answer: CheckedContinuation<CGImage, Error>?

    static func take(_ target: Target, max limit: Size?, within seconds: Double) async throws -> CGImage {
        let shot = Shot()
        let configuration = Target.configuration(target.size.within(limit))
        return try await withCheckedThrowingContinuation { (answer: CheckedContinuation<CGImage, Error>) in
            shot.queue.async { shot.begin(target.filter, configuration, seconds, answer) }
        }
    }

    private func begin(_ filter: SCContentFilter, _ configuration: SCStreamConfiguration, _ seconds: Double, _ answer: CheckedContinuation<CGImage, Error>) {
        self.answer = answer
        // This also keeps the object alive until then.
        queue.asyncAfter(deadline: .now() + seconds) { self.end(nil, Failure(code: "no-picture", message: "No picture arrived")) }
        if #available(macOS 14.0, *) {
            SCScreenshotManager.captureImage(contentFilter: filter, configuration: configuration) { image, error in
                self.queue.async { self.end(image, error) }
            }
            return
        }
        let s = SCStream(filter: filter, configuration: configuration, delegate: self)
        stream = s
        do {
            try s.addStreamOutput(self, type: .screen, sampleHandlerQueue: queue)
        } catch {
            return end(nil, error)
        }
        s.startCapture { error in
            if let error = error { self.queue.async { self.end(nil, error) } }
        }
    }

    private func end(_ image: CGImage?, _ error: Error?) {
        guard let answer = answer else { return }
        self.answer = nil
        stream?.stopCapture { _ in }
        stream = nil
        if let image = image {
            answer.resume(returning: image)
        } else {
            answer.resume(throwing: error ?? Failure(code: "no-picture", message: "No picture arrived"))
        }
    }

    func stream(_ stream: SCStream, didOutputSampleBuffer sampleBuffer: CMSampleBuffer, of type: SCStreamOutputType) {
        guard type == .screen, sampleBuffer.isValid, let picture = completePicture(sampleBuffer) else { return }
        var image: CGImage?
        VTCreateCGImageFromCVPixelBuffer(picture, options: nil, imageOut: &image)
        end(image, nil)
    }

    func stream(_ stream: SCStream, didStopWithError error: Error) {
        queue.async { self.end(nil, error) }
    }
}

/// `type` is "public.png" or "public.jpeg".
func encode(_ image: CGImage, as type: String) -> Data? {
    let data = NSMutableData()
    guard let file = CGImageDestinationCreateWithData(data as CFMutableData, type as CFString, 1, nil) else { return nil }
    CGImageDestinationAddImage(file, image, [kCGImageDestinationLossyCompressionQuality as String: 0.8] as CFDictionary)
    return CGImageDestinationFinalize(file) ? data as Data : nil
}

func takeStill(_ o: Options, _ content: SCShareableContent) async throws {
    let target = try Target.find(o, in: content)
    let image = try await Shot.take(target, max: o.max, within: 5)
    guard let data = encode(image, as: "public.png") else { throw Failure(code: "encoder", message: "The picture could not be saved") }
    do {
        try data.write(to: URL(fileURLWithPath: o.output))
    } catch {
        throw Failure(code: "write", message: "The picture could not be written: \(error.localizedDescription)")
    }
    say(["type": "still", "width": image.width, "height": image.height, "scale": target.scale])
}

// ---------- List ----------

/// Several at once, because each one takes a moment. Whatever is not there in time stays empty.
func takeThumbnails(_ targets: [Target], _ limit: Size) async -> [String] {
    var all = [String](repeating: "", count: targets.count)
    let end = now() + 5
    for first in stride(from: 0, to: targets.count, by: 6) where now() < end {
        await withTaskGroup(of: (Int, String).self) { group in
            for i in first..<min(first + 6, targets.count) {
                let target = targets[i]
                group.addTask {
                    guard let image = try? await Shot.take(target, max: limit, within: 1.5) else { return (i, "") }
                    return (i, encode(image, as: "public.jpeg")?.base64EncodedString() ?? "")
                }
            }
            for await (i, thumbnail) in group { all[i] = thumbnail }
        }
    }
    return all
}

@MainActor
func screenNames() -> [CGDirectDisplayID: String] {
    var names: [CGDirectDisplayID: String] = [:]
    for screen in NSScreen.screens {
        if let id = screen.deviceDescription[NSDeviceDescriptionKey("NSScreenNumber")] as? NSNumber { names[id.uint32Value] = screen.localizedName }
    }
    return names
}

func printList(_ content: SCShareableContent, _ o: Options) async {
    func box(_ r: CGRect) -> [String: Any] {
        ["x": Double(r.origin.x), "y": Double(r.origin.y), "width": Double(r.width), "height": Double(r.height)]
    }
    let names = await screenNames()
    var displays: [[String: Any]] = []
    var targets: [Target] = []
    let ours = content.applications.filter { $0.processID == o.excludePid }
    for d in content.displays {
        var entry = box(d.frame)
        entry["bounds"] = box(d.frame)
        entry["id"] = Int(d.displayID)
        entry["name"] = names[d.displayID] ?? "Screen \(displays.count + 1)"
        entry["scale"] = Target.scale(of: d)
        entry["primary"] = d.displayID == CGMainDisplayID()
        displays.append(entry)
        if o.thumbnails != nil { targets.append(Target(d, without: ours)) }
    }
    var windows: [[String: Any]] = []
    for w in content.windows {
        // Layer 0 holds ordinary windows; menus, the Dock and the like are on others.
        guard w.windowLayer == 0, let app = w.owningApplication, app.processID != o.excludePid else { continue }
        guard let title = w.title, !title.isEmpty, w.frame.width >= 40, w.frame.height >= 40 else { continue }
        windows.append(["id": Int(w.windowID), "title": title, "app": app.applicationName, "pid": Int(app.processID), "bounds": box(w.frame)])
        if o.thumbnails != nil { targets.append(Target(w, on: content.displays)) }
    }
    if let limit = o.thumbnails {
        let thumbnails = await takeThumbnails(targets, limit)
        for i in displays.indices { displays[i]["thumbnail"] = thumbnails[i] }
        for i in windows.indices { windows[i]["thumbnail"] = thumbnails[displays.count + i] }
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
        let target = try Target.find(o, in: content)
        scale = target.scale
        let c = Target.configuration(target.size)
        c.minimumFrameInterval = CMTime(value: 1, timescale: CMTimeScale(o.fps))
        c.queueDepth = 6
        configuration = c
        let s = SCStream(filter: target.filter, configuration: c, delegate: self)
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

    // ---------- Pictures ----------

    func stream(_ stream: SCStream, didOutputSampleBuffer sampleBuffer: CMSampleBuffer, of type: SCStreamOutputType) {
        guard type == .screen, !ending, sampleBuffer.isValid, let source = completePicture(sampleBuffer) else { return }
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

// ---------- Sound ----------

/// Keeps the amount of sound equal to the time passed. Counts samples, one for both channels together.
/// The same rules as native/win/src/filler.rs, which has tests.
struct Filler {
    static let rate = 48000.0
    let start: Double
    private var sent = 0
    /// Silence was sent last, so the next sound may start anywhere
    private var quiet = true
    /// Seconds to wait for sound before silence is sent instead
    private(set) var late = 0.1

    init(start: Double) { self.start = start }

    private func missing(_ until: Double) -> Int { Int(((until - start) * Filler.rate).rounded()) - sent }

    /// Silence to send up to a moment, at most a second at once
    mutating func until(_ moment: Double) -> Int {
        let count = min(max(missing(moment), 0), Int(Filler.rate))
        sent += count
        if count > 0 { quiet = true }
        return count
    }

    /// Where sound goes that began at `moment` and has come now: silence before it, samples to leave out at its
    /// beginning, and whether its last sample is sent again
    mutating func place(_ moment: Double, _ count: Int, _ now: Double) -> (silence: Int, skip: Int, again: Bool) {
        // A system that is slow to deliver gets more time, or its sound would always be replaced by silence.
        late = min(max(late, now - moment + 0.05), 1)
        let off = missing(moment)
        var (silence, skip, again) = (0, 0, false)
        if off > 2400 || (quiet && off > 0) {
            silence = off
        } else if off < -2400 || (quiet && off < 0) {
            skip = min(-off, count)
        } else if off > 240 {
            // The clocks of the computer and the sound drift apart. One sample at a time can't be heard.
            again = count > 0
        } else if off < -240 {
            skip = min(1, count)
        }
        quiet = quiet && skip == count
        sent += silence + count - skip + (again ? 1 : 0)
        return (silence, skip, again)
    }
}

/// Everything the Mac plays, as raw samples on the output. Everything here runs on `queue`.
final class Sound: NSObject, SCStreamOutput, SCStreamDelegate, @unchecked Sendable {
    let queue = DispatchQueue(label: "sound", qos: .userInteractive)
    /// Apart, because an app that is busy must not hold up the sound
    private let output = DispatchQueue(label: "sound-output", qos: .userInitiated)
    private let excludePid: pid_t?
    private var capture: SCStream?
    private var filler: Filler?
    private var timer: DispatchSourceTimer?
    /// Pieces that are not written yet
    private var waiting = 0
    private var ending = false
    /// More than half a minute. What comes after that is lost, and silence takes its place.
    private var isFull: Bool { waiting > 2000 }

    init(excludePid: pid_t?) { self.excludePid = excludePid }

    /// The clock of the captured sound stands still while the Mac sleeps.
    private func slept() -> Double {
        (Double(clock_gettime_nsec_np(CLOCK_MONOTONIC_RAW)) - Double(clock_gettime_nsec_np(CLOCK_UPTIME_RAW))) / 1e9
    }

    func open() {
        Task {
            do {
                // Hidden windows too, so that our own app is found while its windows are hidden.
                let content = try await SCShareableContent.excludingDesktopWindows(false, onScreenWindowsOnly: false)
                self.queue.async { self.start(content) }
            } catch {
                self.queue.async { self.failed(error) }
            }
        }
    }

    private func start(_ content: SCShareableContent) {
        if ending { return }
        guard let display = content.displays.first(where: { $0.displayID == CGMainDisplayID() }) ?? content.displays.first else {
            return failed(Failure(code: "capture", message: "Recording sound needs a screen"))
        }
        // The sound of all programs comes with any screen. Its picture can't be turned off, so it is tiny and rare.
        let c = Target.configuration(Size(width: 2, height: 2))
        c.minimumFrameInterval = CMTime(value: 1, timescale: 1)
        c.capturesAudio = true
        c.sampleRate = Int(Filler.rate)
        c.channelCount = 2
        c.excludesCurrentProcessAudio = true
        let s = SCStream(filter: Target(display, without: content.applications.filter { $0.processID == excludePid }).filter, configuration: c, delegate: self)
        capture = s
        do {
            // Without an output for pictures the system complains about every one.
            try s.addStreamOutput(self, type: .screen, sampleHandlerQueue: queue)
            try s.addStreamOutput(self, type: .audio, sampleHandlerQueue: queue)
        } catch {
            return failed(error)
        }
        s.startCapture { error in
            self.queue.async {
                guard self.capture === s else { return }
                if let error = error { self.failed(error) } else { self.begin() }
            }
        }
    }

    private func begin() {
        if filler != nil || ending { return }
        filler = Filler(start: now() + slept())
        let head = "{\"type\":\"sound\",\"rate\":\(Int(Filler.rate)),\"channels\":2,\"startedAt\":\(Int(wall().rounded()))}\n"
        send(Data(head.utf8))
        let t = DispatchSource.makeTimerSource(queue: queue)
        t.schedule(deadline: .now() + 0.02, repeating: 0.02, leeway: .milliseconds(5))
        t.setEventHandler { [weak self] in
            guard let self = self, let late = self.filler?.late else { return }
            self.fill(upTo: now() + self.slept() - late)
        }
        t.resume()
        timer = t
    }

    /// Silence for the time in which nothing came. After the Mac slept this can be hours.
    private func fill(upTo moment: Double) {
        while !isFull {
            let count = filler?.until(moment) ?? 0
            if count == 0 { return }
            send(Data(count: count * 8))
        }
    }

    private func send(_ data: Data) {
        waiting += 1
        output.async {
            // The app is gone.
            if !writeAll(data, to: 1) { exit(0) }
            self.queue.async { self.waiting -= 1 }
        }
    }

    func stream(_ stream: SCStream, didOutputSampleBuffer sampleBuffer: CMSampleBuffer, of type: SCStreamOutputType) {
        guard type == .audio, !ending, filler != nil, sampleBuffer.isValid else { return }
        let count = CMSampleBufferGetNumSamples(sampleBuffer)
        if count <= 0 { return }
        let time = now()
        var moment = CMTimeGetSeconds(CMSampleBufferGetPresentationTimeStamp(sampleBuffer))
        if !(moment > time - 3 && moment < time + 0.05) { moment = time - Double(count) / Filler.rate }
        let extra = slept()
        fill(upTo: moment + extra - 1)
        guard !isFull, let samples = interleaved(sampleBuffer, count),
              let place = filler?.place(moment + extra, count, time + extra) else { return }
        var data = Data(count: place.silence * 8)
        samples.withUnsafeBytes { (bytes: UnsafeRawBufferPointer) in
            data.append(contentsOf: bytes[(place.skip * 8)...])
            if place.again { data.append(contentsOf: bytes[(bytes.count - 8)...]) }
        }
        send(data)
    }

    /// ScreenCaptureKit gives each channel apart.
    private func interleaved(_ sampleBuffer: CMSampleBuffer, _ count: Int) -> [Float]? {
        try? sampleBuffer.withAudioBufferList { list, _ -> [Float] in
            var out = [Float](repeating: 0, count: count * 2)
            if list.count == 0 { return out }
            for channel in 0..<2 {
                let buffer = list[min(channel, list.count - 1)]
                guard let data = buffer.mData?.assumingMemoryBound(to: Float.self) else { continue }
                let step = max(1, Int(buffer.mNumberChannels))
                let offset = min(channel, step - 1)
                let has = min(count, Int(buffer.mDataByteSize) / 4 / step)
                for i in 0..<has { out[i * 2 + channel] = data[i * step + offset] }
            }
            return out
        }
    }

    func stream(_ stream: SCStream, didStopWithError error: Error) {
        queue.async {
            if self.capture === stream { self.failed(error) }
        }
    }

    /// Ends when it never began or was forbidden. Otherwise, such as after sleep, it tries again.
    private func failed(_ error: Error) {
        if ending { return }
        capture = nil
        let f = (error as? Failure) ?? captureFailure(error)
        // -3817 is SCStreamError.userStopped
        if filler == nil || f.code == "permission" || (error as NSError).code == -3817 { fail(f.code, f.message) }
        queue.asyncAfter(deadline: .now() + 1) { self.open() }
    }

    func finish() {
        if ending { return }
        fill(upTo: now() + slept())
        ending = true
        timer?.cancel()
        capture?.stopCapture { _ in }
        output.async { exit(0) }
        DispatchQueue.global().asyncAfter(deadline: .now() + 2) { exit(0) }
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
let sound = Sound(excludePid: options.excludePid)

if options.sound {
    sound.open()
} else {
    Task {
        do {
            // Hidden windows too, so that our own app is found while its windows are hidden.
            let content = try await SCShareableContent.excludingDesktopWindows(false, onScreenWindowsOnly: options.list)
            if options.list {
                await printList(content, options)
                exit(0)
            }
            if options.still {
                try await takeStill(options, content)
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
            let f = (error as? Failure) ?? captureFailure(error)
            fail(f.code, f.message)
        }
    }
}

if !options.list && !options.still {
    let reader = Thread {
        while let line = readLine() {
            if !options.sound {
                recorder.queue.async { recorder.command(line) }
            } else if line.split(separator: " ").first == "stop" {
                break
            }
        }
        if options.sound {
            sound.queue.async { sound.finish() }
        } else {
            recorder.queue.async { recorder.finish(now(), "input-closed") }
        }
    }
    reader.start()
}
dispatchMain()
