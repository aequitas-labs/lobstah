import Capacitor
import Foundation
import FirebaseCore

@objc(GlassShellPlugin)
public class GlassShellPlugin: CAPPlugin, CAPBridgedPlugin {
    static let bridgeVersion = 1
    static let capabilities = ["sign-in", "passkeys", "widget", "share", "shortcuts"]

    public let identifier = "GlassShellPlugin"
    public let jsName = "GlassShell"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "info", returnType: CAPPluginReturnPromise)
    ]

    @objc func info(_ call: CAPPluginCall) {
        let bundle = Bundle.main.infoDictionary ?? [:]
        call.resolve([
            "shellVersion": bundle["CFBundleShortVersionString"] as? String ?? "unknown",
            "shellBuild": bundle["CFBundleVersion"] as? String ?? "unknown",
            "bridgeVersion": GlassShellPlugin.bridgeVersion,
            "capabilities": GlassShellPlugin.capabilities + (FirebaseApp.app() == nil ? [] : ["push"])
        ])
    }
}
