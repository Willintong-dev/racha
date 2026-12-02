import UIKit
import Capacitor
import UserNotifications
import LocalAuthentication
import WidgetKit

@UIApplicationMain
class AppDelegate: UIResponder, UIApplicationDelegate, UNUserNotificationCenterDelegate {

    var window: UIWindow?

    // MARK: Bloqueo con Face ID (se enciende en Perfil; la web deja "1" en CapacitorStorage.racha.faceLock)
    // Como en un banco: pide Face ID al abrir Racha y cada vez que vuelves a ella desde otra app o la pantalla de inicio.

    private var needsUnlock = false
    private var authenticating = false

    private var faceLockOn: Bool {
        UserDefaults.standard.string(forKey: "CapacitorStorage.racha.faceLock") == "1"
    }

    private lazy var cover: UIView = {
        let v = UIView()
        v.backgroundColor = UIColor(red: 11 / 255, green: 11 / 255, blue: 20 / 255, alpha: 1)
        v.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        let icon = UILabel()
        icon.text = "🔒"
        icon.font = .systemFont(ofSize: 56)
        let title = UILabel()
        title.text = "Racha está bloqueada"
        title.textColor = .white
        title.font = .boldSystemFont(ofSize: 20)
        let button = UIButton(type: .system)
        button.setTitle("Desbloquear", for: .normal)
        button.setTitleColor(.white, for: .normal)
        button.titleLabel?.font = .boldSystemFont(ofSize: 17)
        button.backgroundColor = UIColor(red: 139 / 255, green: 92 / 255, blue: 246 / 255, alpha: 1)
        button.layer.cornerRadius = 14
        button.contentEdgeInsets = UIEdgeInsets(top: 12, left: 32, bottom: 12, right: 32)
        button.addTarget(self, action: #selector(unlockTapped), for: .touchUpInside)
        let stack = UIStackView(arrangedSubviews: [icon, title, button])
        stack.axis = .vertical
        stack.alignment = .center
        stack.spacing = 16
        stack.translatesAutoresizingMaskIntoConstraints = false
        v.addSubview(stack)
        NSLayoutConstraint.activate([
            stack.centerXAnchor.constraint(equalTo: v.centerXAnchor),
            stack.centerYAnchor.constraint(equalTo: v.centerYAnchor),
        ])
        return v
    }()

    private func showCover() {
        guard let w = window else { return }
        cover.frame = w.bounds
        if cover.superview == nil { w.addSubview(cover) }
        w.bringSubviewToFront(cover)
    }

    private func hideCover() {
        cover.removeFromSuperview()
    }

    @objc private func unlockTapped() {
        authenticate()
    }

    private func authenticate() {
        guard !authenticating else { return }
        let context = LAContext()
        var error: NSError?
        // Sin Face ID ni código en el teléfono no hay cómo bloquear: se abre para no dejarte afuera
        guard context.canEvaluatePolicy(.deviceOwnerAuthentication, error: &error) else {
            needsUnlock = false
            hideCover()
            return
        }
        authenticating = true
        context.evaluatePolicy(.deviceOwnerAuthentication, localizedReason: "Desbloquear Racha") { ok, _ in
            DispatchQueue.main.async {
                self.authenticating = false
                if ok {
                    self.needsUnlock = false
                    self.hideCover()
                }
            }
        }
    }

    /// El widget lee de la nube (src/lib/widget.ts sube los números): al salir de la app se le pide que se actualice
    private func refreshWidget() {
        WidgetCenter.shared.reloadAllTimelines()
    }

    // MARK: Ciclo de vida

    func application(_ application: UIApplication, didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]?) -> Bool {
        // Notificaciones propias de Racha (resultado de cada SMS): se pide permiso la primera vez que abres la app
        let center = UNUserNotificationCenter.current()
        center.delegate = self
        center.requestAuthorization(options: [.alert, .sound, .badge]) { _, _ in }
        needsUnlock = faceLockOn
        return true
    }

    /// Con Racha abierta, la notificación también se muestra
    func userNotificationCenter(_ center: UNUserNotificationCenter, willPresent notification: UNNotification, withCompletionHandler completionHandler: @escaping (UNNotificationPresentationOptions) -> Void) {
        completionHandler([.banner, .list, .sound])
    }

    /// Tocar "SMS por revisar": deja la marca que lee la web (src/lib/openReview.ts) para abrir la revisión en Inicio
    func userNotificationCenter(_ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse, withCompletionHandler completionHandler: @escaping () -> Void) {
        if (response.notification.request.content.userInfo["open"] as? String) == "review" {
            UserDefaults.standard.set("1", forKey: "CapacitorStorage.racha.openReview")
        }
        completionHandler()
    }

    func applicationWillResignActive(_ application: UIApplication) {
        // Tapa los montos en el selector de apps (el diálogo de Face ID también pasa por aquí: ahí no se toca nada)
        if faceLockOn && !authenticating { showCover() }
    }

    func applicationDidEnterBackground(_ application: UIApplication) {
        // Saliste de verdad (no un aviso ni el centro de control): al volver se pide Face ID
        if faceLockOn {
            needsUnlock = true
            showCover()
        }
        refreshWidget()
    }

    func applicationWillEnterForeground(_ application: UIApplication) {
    }

    func applicationDidBecomeActive(_ application: UIApplication) {
        guard !authenticating else { return }
        if faceLockOn {
            if needsUnlock {
                showCover()
                // Un instante para que la app esté del todo activa (si no, iOS a veces cancela el Face ID)
                DispatchQueue.main.asyncAfter(deadline: .now() + 0.3) { [weak self] in
                    guard let self = self, self.needsUnlock, UIApplication.shared.applicationState == .active else { return }
                    self.authenticate()
                }
            } else {
                hideCover()
            }
        } else {
            needsUnlock = false
            hideCover()
        }
    }

    func applicationWillTerminate(_ application: UIApplication) {
    }

    func application(_ app: UIApplication, open url: URL, options: [UIApplication.OpenURLOptionsKey: Any] = [:]) -> Bool {
        // Called when the app was launched with a url. Feel free to add additional processing here,
        // but if you want the App API to support tracking app url opens, make sure to keep this call
        return ApplicationDelegateProxy.shared.application(app, open: url, options: options)
    }

    func application(_ application: UIApplication, continue userActivity: NSUserActivity, restorationHandler: @escaping ([UIUserActivityRestoring]?) -> Void) -> Bool {
        // Called when the app was launched with an activity, including Universal Links.
        // Feel free to add additional processing here, but if you want the App API to support
        // tracking app url opens, make sure to keep this call
        return ApplicationDelegateProxy.shared.application(application, continue: userActivity, restorationHandler: restorationHandler)
    }

}
