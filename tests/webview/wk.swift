import AppKit
import WebKit
final class D: NSObject, NSApplicationDelegate {
  var w: NSWindow!; var v: WKWebView!; var o: NSKeyValueObservation?
  func applicationDidFinishLaunching(_ n: Notification) {
    v = WKWebView(frame: NSRect(x: 0, y: 0, width: 600, height: 300))
    w = NSWindow(contentRect: v.frame, styleMask: [.titled], backing: .buffered, defer: false)
    w.contentView = v; w.orderFront(nil)
    o = v.observe(\.title) { v, _ in if let t = v.title, t.hasPrefix("DONE") { print(t.dropFirst(5)); exit(0) } }
    v.load(URLRequest(url: URL(string: "http://localhost:8099/probe.html")!))
    DispatchQueue.main.asyncAfter(deadline: .now() + 80) { print("timeout"); exit(1) }
  }
}
let d = D(); NSApplication.shared.delegate = d; NSApplication.shared.setActivationPolicy(.accessory); NSApplication.shared.run()
