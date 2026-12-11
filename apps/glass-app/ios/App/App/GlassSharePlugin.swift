import Capacitor
import Foundation

@objc(GlassSharePlugin)
public class GlassSharePlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "GlassSharePlugin"
    public let jsName = "GlassShare"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "connect", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "disconnect", returnType: CAPPluginReturnPromise)
    ]

    @objc func connect(_ call: CAPPluginCall) {
        guard let token = call.getString("token"), token.hasPrefix(GlassHelmMessages.tokenPrefix),
              let messages = call.getString("messages").flatMap(URL.init(string:)),
              let server = bridge?.config.serverURL, GlassLinks.isHelmMessages(messages, server: server) else {
            call.reject("Sharing sends only to this glass's helm.")
            return
        }
        GlassHelmMessages.connect(token: token, messages: messages)
        call.resolve()
    }

    @objc func disconnect(_ call: CAPPluginCall) {
        GlassHelmMessages.disconnect()
        call.resolve()
    }
}
