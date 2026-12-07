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

final class GeometryViewController: CAPBridgeViewController, UIGestureRecognizerDelegate {
    override var preferredStatusBarStyle: UIStatusBarStyle { .lightContent }

    override func capacitorDidLoad() {
        webView?.allowsBackForwardNavigationGestures = false
        webView?.scrollView.contentInsetAdjustmentBehavior = .never
        webView?.isOpaque = false
        webView?.backgroundColor = UIColor(red: 14 / 255, green: 17 / 255, blue: 22 / 255, alpha: 1)
        webView?.scrollView.backgroundColor = webView?.backgroundColor
        let fixtureBackGesture = UIPanGestureRecognizer(target: self, action: #selector(returnToPreviousFixtureScreen))
        fixtureBackGesture.maximumNumberOfTouches = 1
        fixtureBackGesture.cancelsTouchesInView = false
        fixtureBackGesture.delegate = self
        webView?.scrollView.addGestureRecognizer(fixtureBackGesture)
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

    @objc private func returnToPreviousFixtureScreen(_ gesture: UIPanGestureRecognizer) {
        guard gesture.state == .ended,
              gesture.translation(in: view).x > 80 else { return }
        webView?.evaluateJavaScript("window.history.back()")
    }
}
