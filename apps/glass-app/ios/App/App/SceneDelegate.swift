import UIKit
import Capacitor

class SceneDelegate: UIResponder, UIWindowSceneDelegate {
    var window: UIWindow?
    private let glass = GlassViewController()

    func scene(_ scene: UIScene, willConnectTo session: UISceneSession, options connectionOptions: UIScene.ConnectionOptions) {
        guard let windowScene = scene as? UIWindowScene else { return }

        glass.launchLink = connectionOptions.userActivities.compactMap(Self.browsingLink).first ?? connectionOptions.urlContexts.first?.url
        window = UIWindow(windowScene: windowScene)
        window?.rootViewController = glass
        window?.makeKeyAndVisible()

        SceneDelegateProxy.shared.scene(scene, willConnectTo: session, options: connectionOptions)
    }

    func scene(_ scene: UIScene, openURLContexts URLContexts: Set<UIOpenURLContext>) {
        if let link = URLContexts.first?.url { glass.open(link) }
        SceneDelegateProxy.shared.scene(scene, openURLContexts: URLContexts)
    }

    func scene(_ scene: UIScene, continue userActivity: NSUserActivity) {
        if let link = Self.browsingLink(userActivity) { glass.open(link) }
        SceneDelegateProxy.shared.scene(scene, continue: userActivity)
    }

    private static func browsingLink(_ activity: NSUserActivity) -> URL? {
        activity.activityType == NSUserActivityTypeBrowsingWeb ? activity.webpageURL : nil
    }
}

final class GlassViewController: CAPBridgeViewController, UIGestureRecognizerDelegate {
    var launchLink: URL?

    override var preferredStatusBarStyle: UIStatusBarStyle { .lightContent }

    override func capacitorDidLoad() {
        bridge?.registerPluginInstance(GlassSignInPlugin())
        bridge?.registerPluginInstance(GlassShellPlugin())
        bridge?.registerPluginInstance(GlassWidgetPlugin())
        bridge?.registerPluginInstance(GlassSharePlugin())
        webView?.allowsBackForwardNavigationGestures = false
        webView?.scrollView.contentInsetAdjustmentBehavior = .never
        webView?.isOpaque = false
        webView?.backgroundColor = UIColor(red: 14 / 255, green: 17 / 255, blue: 22 / 255, alpha: 1)
        webView?.scrollView.backgroundColor = webView?.backgroundColor
        let edgeBackGesture = UIPanGestureRecognizer(target: self, action: #selector(returnToPreviousScreen))
        edgeBackGesture.maximumNumberOfTouches = 1
        edgeBackGesture.cancelsTouchesInView = false
        edgeBackGesture.delegate = self
        webView?.scrollView.addGestureRecognizer(edgeBackGesture)
    }

    override func viewDidLoad() {
        super.viewDidLoad()
        if let link = launchLink {
            launchLink = nil
            open(link)
        }
        GlassShortcutRoutes.attach(self)
    }

    func open(_ link: URL) {
        guard let server = bridge?.config.serverURL, let route = GlassLinks.appRoute(link, server: server) else { return }
        webView?.load(URLRequest(url: route))
    }

    func open(_ shortcut: GlassShortcutRoute) {
        guard let server = bridge?.config.serverURL, let link = GlassLinks.shortcutRoute(shortcut, server: server) else { return }
        open(link)
    }

    func gestureRecognizerShouldBegin(_ gestureRecognizer: UIGestureRecognizer) -> Bool {
        guard let gesture = gestureRecognizer as? UIPanGestureRecognizer else { return false }
        let movement = gesture.translation(in: view)
        let origin = gesture.location(in: view).x - movement.x
        return origin >= 0 && origin <= 24 && movement.x > abs(movement.y)
    }

    func gestureRecognizer(_ gestureRecognizer: UIGestureRecognizer, shouldRecognizeSimultaneouslyWith otherGestureRecognizer: UIGestureRecognizer) -> Bool {
        return true
    }

    @objc private func returnToPreviousScreen(_ gesture: UIPanGestureRecognizer) {
        guard gesture.state == .ended,
              gesture.translation(in: view).x > 80 else { return }
        webView?.evaluateJavaScript("window.history.back()")
    }
}
