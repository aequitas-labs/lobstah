import Capacitor
import Foundation
import WidgetKit

@objc(GlassWidgetPlugin)
public class GlassWidgetPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "GlassWidgetPlugin"
    public let jsName = "GlassWidget"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "connect", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "disconnect", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "refresh", returnType: CAPPluginReturnPromise)
    ]

    @objc func connect(_ call: CAPPluginCall) {
        guard let token = call.getString("token"), token.hasPrefix(GlassWidgetStore.tokenPrefix),
              let feed = call.getString("feed").flatMap(URL.init(string:)),
              let server = bridge?.config.serverURL, GlassLinks.isWidgetFeed(feed, server: server) else {
            call.reject("The widget reads only this glass's attention feed.")
            return
        }
        GlassWidgetStore.connect(token: token, feed: feed)
        WidgetCenter.shared.reloadAllTimelines()
        call.resolve()
    }

    @objc func disconnect(_ call: CAPPluginCall) {
        GlassWidgetStore.disconnect()
        WidgetCenter.shared.reloadAllTimelines()
        call.resolve()
    }

    @objc func refresh(_ call: CAPPluginCall) {
        WidgetCenter.shared.reloadAllTimelines()
        call.resolve()
    }
}
