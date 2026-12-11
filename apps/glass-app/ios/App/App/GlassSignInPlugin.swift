import AuthenticationServices
import Capacitor
import UIKit

@objc(GlassSignInPlugin)
public class GlassSignInPlugin: CAPPlugin, CAPBridgedPlugin, ASWebAuthenticationPresentationContextProviding {
    public let identifier = "GlassSignInPlugin"
    public let jsName = "GlassSignIn"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "open", returnType: CAPPluginReturnPromise)
    ]
    private var browserSession: ASWebAuthenticationSession?

    @objc func open(_ call: CAPPluginCall) {
        guard let server = bridge?.config.serverURL,
              let link = call.getString("url").flatMap(URL.init(string:)),
              GlassLinks.isSignInStart(link, server: server),
              let host = server.host() else {
            call.reject("Sign-in must start on this glass.")
            return
        }
        DispatchQueue.main.async {
            let session = ASWebAuthenticationSession(url: link, callback: .https(host: host, path: GlassLinks.signInReturnPath)) { [weak self] returned, error in
                self?.browserSession = nil
                if let returned, GlassLinks.appRoute(returned, server: server) != nil {
                    call.resolve(["returnUrl": returned.absoluteString])
                } else if let error = error as? ASWebAuthenticationSessionError, error.code == .canceledLogin {
                    call.resolve(["cancelled": true])
                } else {
                    call.reject("Sign-in didn't finish.")
                }
            }
            session.presentationContextProvider = self
            session.prefersEphemeralWebBrowserSession = false
            self.browserSession = session
            if !session.start() {
                self.browserSession = nil
                call.reject("Sign-in didn't start.")
            }
        }
    }

    public func presentationAnchor(for session: ASWebAuthenticationSession) -> ASPresentationAnchor {
        bridge?.viewController?.view.window ?? ASPresentationAnchor()
    }
}
