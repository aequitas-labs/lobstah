import UIKit
import Capacitor

#if !DEBUG
#error("The geometry fixture supports Debug builds only.")
#endif

class SceneDelegate: UIResponder, UIWindowSceneDelegate {
    var window: UIWindow?

    func scene(_ scene: UIScene, willConnectTo session: UISceneSession, options connectionOptions: UIScene.ConnectionOptions) {
        guard let windowScene = scene as? UIWindowScene else { return }

        window = UIWindow(windowScene: windowScene)
        window?.rootViewController = GeometryViewController()
        window?.makeKeyAndVisible()

        SceneDelegateProxy.shared.scene(scene, willConnectTo: session, options: connectionOptions)
    }

    func scene(_ scene: UIScene, openURLContexts URLContexts: Set<UIOpenURLContext>) {
        SceneDelegateProxy.shared.scene(scene, openURLContexts: URLContexts)
    }

    func scene(_ scene: UIScene, continue userActivity: NSUserActivity) {
        SceneDelegateProxy.shared.scene(scene, continue: userActivity)
    }
}

final class GeometryViewController: CAPBridgeViewController {
    override var preferredStatusBarStyle: UIStatusBarStyle { .lightContent }

    override func capacitorDidLoad() {
        webView?.allowsBackForwardNavigationGestures = false
        webView?.scrollView.contentInsetAdjustmentBehavior = .never
        webView?.isOpaque = false
        webView?.backgroundColor = UIColor(red: 14 / 255, green: 17 / 255, blue: 22 / 255, alpha: 1)
        webView?.scrollView.backgroundColor = webView?.backgroundColor
        let fixtureBackGesture = UIScreenEdgePanGestureRecognizer(target: self, action: #selector(returnToPreviousFixtureScreen))
        fixtureBackGesture.edges = .left
        webView?.addGestureRecognizer(fixtureBackGesture)
        webView?.scrollView.panGestureRecognizer.require(toFail: fixtureBackGesture)
    }

    @objc private func returnToPreviousFixtureScreen(_ gesture: UIScreenEdgePanGestureRecognizer) {
        guard gesture.state == .ended,
              gesture.translation(in: view).x > 80 || gesture.velocity(in: view).x > 500 else { return }
        webView?.evaluateJavaScript("window.history.back()")
    }
}
