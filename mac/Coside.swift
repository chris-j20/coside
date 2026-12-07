import AppKit
import UniformTypeIdentifiers
import WebKit

@MainActor
final class CosideApp: NSObject, NSApplicationDelegate, WKNavigationDelegate, WKUIDelegate, WKScriptMessageHandler {
    private let port = Bundle.main.object(forInfoDictionaryKey: "CosidePort") as? Int ?? 4317
    private var address: URL { URL(string: "http://127.0.0.1:\(port)/")! }
    private var window: NSWindow!
    private var webView: WKWebView!
    private var server: Process?
    private var startup: Task<Void, Never>?
    private let defaults = UserDefaults.standard

    func applicationDidFinishLaunching(_ notification: Notification) {
        NSApp.setActivationPolicy(.regular)
        if let iconURL = Bundle.main.url(forResource: "Coside", withExtension: "icns"),
           let icon = NSImage(contentsOf: iconURL) {
            NSApp.applicationIconImage = icon
        }
        makeMenu()
        window = NSWindow(
            contentRect: NSRect(x: 0, y: 0, width: 322, height: 780),
            styleMask: [.titled, .closable, .miniaturizable, .resizable],
            backing: .buffered,
            defer: false
        )
        window.title = "Coside"
        window.titlebarAppearsTransparent = true
        window.backgroundColor = NSColor(name: nil) { appearance in
            let dark = appearance.bestMatch(from: [.darkAqua, .aqua]) == .darkAqua
            return NSColor(white: (dark ? 32 : 250) / 255, alpha: 1)
        }
        window.contentMinSize = NSSize(width: 258, height: 380)
        window.isReleasedWhenClosed = false
        if let screen = NSScreen.main?.visibleFrame {
            let height = min(screen.height - 12, 920)
            window.setFrame(NSRect(x: screen.minX + 6, y: screen.maxY - height - 6, width: 322, height: height), display: false)
        }
        window.setFrameAutosaveName("CosideSidebar")
        window.level = defaults.bool(forKey: "keepOnTop") ? .floating : .normal

        let configuration = WKWebViewConfiguration()
        configuration.userContentController.add(self, name: "cosideAppearance")
        webView = WKWebView(frame: .zero, configuration: configuration)
        webView.navigationDelegate = self
        webView.uiDelegate = self
        // AppKit popovers use window coordinates, so keep the content view unflipped.
        let content = NSView()
        window.contentView = content
        webView.frame = content.bounds
        webView.autoresizingMask = [.width, .height]
        content.addSubview(webView)
        window.makeKeyAndOrderFront(nil)
        if #available(macOS 14.0, *) {
            NSApp.activate()
        } else {
            NSApp.activate(ignoringOtherApps: true)
        }
        reload()
    }

    func applicationShouldTerminateAfterLastWindowClosed(_ app: NSApplication) -> Bool { true }

    func applicationWillTerminate(_ notification: Notification) {
        startup?.cancel()
        webView.configuration.userContentController.removeScriptMessageHandler(forName: "cosideAppearance")
        if server?.isRunning == true { server?.terminate() }
    }

    @objc private func reload() {
        startup?.cancel()
        startup = Task {
            if await isCoside() {
                webView.load(URLRequest(url: address))
                return
            }
            if server?.isRunning != true {
                // Coside.app runs its own server so that Full Disk Access granted to the app covers
                // reading browser history, without granting it to Node for every script.
                if Task.isCancelled { return }
                guard let resources = Bundle.main.resourceURL,
                      let node = Bundle.main.object(forInfoDictionaryKey: "CosideNodePath") as? String else {
                    showStartupError()
                    return
                }
                let localServer = Process()
                localServer.executableURL = URL(fileURLWithPath: node)
                localServer.arguments = [resources.appendingPathComponent("server/index.mjs").path]
                localServer.environment = ProcessInfo.processInfo.environment
                localServer.environment?["COSIDE_PORT"] = String(port)
                let log = serverLog()
                localServer.standardOutput = log ?? FileHandle.nullDevice
                localServer.standardError = log ?? FileHandle.nullDevice
                do {
                    try localServer.run()
                    server = localServer
                } catch {
                    showStartupError()
                    return
                }
            }
            for _ in 0..<25 {
                if Task.isCancelled { return }
                if await isCoside() {
                    webView.load(URLRequest(url: address))
                    return
                }
                try? await Task.sleep(for: .milliseconds(200))
            }
            showStartupError()
        }
    }

    private func serverLog() -> FileHandle? {
        let logs = FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent("Library/Logs")
        let file = logs.appendingPathComponent("Coside.log")
        try? FileManager.default.createDirectory(at: logs, withIntermediateDirectories: true)
        if !FileManager.default.fileExists(atPath: file.path) {
            FileManager.default.createFile(atPath: file.path, contents: nil, attributes: [.posixPermissions: 0o600])
        }
        guard let handle = try? FileHandle(forWritingTo: file) else { return nil }
        handle.seekToEndOfFile()
        return handle
    }

    private func isCoside() async -> Bool {
        let request = URLRequest(url: address.appendingPathComponent("api/health"), cachePolicy: .reloadIgnoringLocalAndRemoteCacheData, timeoutInterval: 1)
        guard let (data, response) = try? await URLSession.shared.data(for: request),
              (response as? HTTPURLResponse)?.statusCode == 200,
              let object = try? JSONSerialization.jsonObject(with: data) as? [String: String] else { return false }
        return object["app"] == "Coside"
    }

    private func showStartupError() {
        guard !Task.isCancelled else { return }
        webView.loadHTMLString("""
        <!doctype html><meta name="viewport" content="width=device-width, initial-scale=1">
        <style>html{color-scheme:light dark}body{font:14px -apple-system;margin:24px}h1{font-size:20px}</style>
        <h1>Coside couldn’t start</h1>
        <p>Check that Node is installed and that port \(port) is available. Choose View → Reload to try again.</p>
        """, baseURL: nil)
    }

    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
        let origin = message.frameInfo.securityOrigin
        guard message.name == "cosideAppearance", message.frameInfo.isMainFrame,
              origin.protocol == address.scheme, origin.host == address.host, origin.port == port,
              let appearance = message.body as? String else { return }
        switch appearance {
        case "light": NSApp.appearance = NSAppearance(named: .aqua)
        case "dark": NSApp.appearance = NSAppearance(named: .darkAqua)
        case "system": NSApp.appearance = nil
        default: break
        }
    }

    private func isBrowserChatLink(_ target: URL) -> Bool {
        guard target.scheme == "https" else { return false }
        if target.host == "claude.ai" { return true }
        return target.host == "chatgpt.com" &&
            target.path.range(of: #"^/dots/[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}~[a-f0-9]{32}$"#,
                              options: [.regularExpression, .caseInsensitive]) != nil
    }

    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction,
                 decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        guard let target = action.request.url else { decisionHandler(.cancel); return }
        if (target.scheme == "http" && target.host == address.host && target.port == address.port)
            || target.absoluteString == "about:blank" {
            decisionHandler(.allow)
            return
        }
        if action.navigationType == .linkActivated {
            let desktop = (target.scheme == "codex" && target.host == "threads") ||
                (target.scheme == "claude" && ["claude.ai", "resume"].contains(target.host ?? ""))
            if desktop || isBrowserChatLink(target) { NSWorkspace.shared.open(target) }
        }
        decisionHandler(.cancel)
    }

    func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration,
                 for action: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
        if action.navigationType == .linkActivated, let url = action.request.url,
           isBrowserChatLink(url) {
            NSWorkspace.shared.open(url)
        }
        return nil
    }

    func webView(_ webView: WKWebView, runOpenPanelWith parameters: WKOpenPanelParameters,
                 initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping ([URL]?) -> Void) {
        let panel = NSOpenPanel()
        panel.allowedContentTypes = [.json]
        panel.canChooseDirectories = false
        panel.beginSheetModal(for: window) { result in
            completionHandler(result == .OK ? panel.urls : nil)
        }
    }

    @objc private func toggleFloating(_ item: NSMenuItem) {
        let enabled = window.level != .floating
        window.level = enabled ? .floating : .normal
        defaults.set(enabled, forKey: "keepOnTop")
        item.state = enabled ? .on : .off
    }

    @objc private func openInBrowser() { NSWorkspace.shared.open(address) }

    private func makeMenu() {
        let menu = NSMenu()
        func submenu(_ title: String) -> NSMenu {
            let item = NSMenuItem()
            let sub = NSMenu(title: title)
            menu.addItem(item)
            item.submenu = sub
            return sub
        }
        let app = submenu("Coside")
        app.addItem(withTitle: "Quit Coside", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q")
        let edit = submenu("Edit")
        edit.addItem(withTitle: "Undo", action: Selector(("undo:")), keyEquivalent: "z")
        edit.addItem(.separator())
        for (title, action, key) in [("Cut", "cut:", "x"), ("Copy", "copy:", "c"), ("Paste", "paste:", "v"), ("Select All", "selectAll:", "a")] {
            edit.addItem(withTitle: title, action: Selector(action), keyEquivalent: key)
        }
        let view = submenu("View")
        view.addItem(withTitle: "Reload", action: #selector(reload), keyEquivalent: "r").target = self
        view.addItem(withTitle: "Open in Browser", action: #selector(openInBrowser), keyEquivalent: "").target = self
        let pin = view.addItem(withTitle: "Keep on Top", action: #selector(toggleFloating(_:)), keyEquivalent: "")
        pin.target = self
        pin.state = defaults.bool(forKey: "keepOnTop") ? .on : .off
        let windows = submenu("Window")
        windows.addItem(withTitle: "Minimize", action: #selector(NSWindow.performMiniaturize(_:)), keyEquivalent: "m")
        windows.addItem(withTitle: "Close", action: #selector(NSWindow.performClose(_:)), keyEquivalent: "w")
        NSApp.windowsMenu = windows
        NSApp.mainMenu = menu
    }
}

@main
struct Coside {
    @MainActor static func main() {
        let application = NSApplication.shared
        let delegate = CosideApp()
        application.delegate = delegate
        application.run()
    }
}
