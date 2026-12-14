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

    private lazy var cover: LockView = {
        let v = LockView()
        v.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        v.button.addTarget(self, action: #selector(unlockTapped), for: .touchUpInside)
        return v
    }()

    private func showCover() {
        guard let w = window else { return }
        cover.layer.removeAllAnimations()
        cover.alpha = 1
        cover.refresh()
        cover.frame = w.bounds
        if cover.superview == nil { w.addSubview(cover) }
        w.bringSubviewToFront(cover)
    }

    /// Al desbloquear se desvanece; si solo tapaba montos (sin pedir Face ID) se quita al instante
    private func hideCover(animated: Bool = false) {
        guard cover.superview != nil else { return }
        if animated {
            UIView.animate(withDuration: 0.35, delay: 0, options: [.curveEaseOut], animations: {
                self.cover.alpha = 0
                self.cover.transform = CGAffineTransform(scaleX: 1.04, y: 1.04)
            }, completion: { _ in
                self.cover.removeFromSuperview()
                self.cover.alpha = 1
                self.cover.transform = .identity
            })
        } else {
            cover.removeFromSuperview()
        }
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
                    self.hideCover(animated: true)
                }
            }
        }
    }

    /// El widget lee de la nube (src/lib/widget.ts sube los números): al salir de la app se le pide que se actualice
    private func refreshWidget() {
        WidgetCenter.shared.reloadAllTimelines()
    }

    // MARK: Aviso de los 7 días (Apple ID gratis + Sideloadly)
    // La firma de la app vence a los 7 días de instalarla: después no abre hasta reinstalarla. La fecha exacta viene en
    // embedded.mobileprovision (dentro de la app). Un día antes llega un aviso, y la web la lee para mostrar el
    // recordatorio en Inicio (CapacitorStorage.racha.signExpires).

    private static let expiryNotice = "racha.signExpiry"

    /// Fecha en que vence la firma de esta instalación (nil si la app no trae perfil, p. ej. en el simulador)
    private func signExpiration() -> Date? {
        guard let path = Bundle.main.path(forResource: "embedded", ofType: "mobileprovision"),
              let data = FileManager.default.contents(atPath: path),
              let text = String(data: data, encoding: .isoLatin1),
              let key = text.range(of: "<key>ExpirationDate</key>"),
              let open = text.range(of: "<date>", range: key.upperBound..<text.endIndex),
              let close = text.range(of: "</date>", range: open.upperBound..<text.endIndex)
        else { return nil }
        return ISO8601DateFormatter().date(from: String(text[open.upperBound..<close.lowerBound]))
    }

    private func scheduleExpiryReminder() {
        guard let expires = signExpiration() else { return }
        UserDefaults.standard.set(ISO8601DateFormatter().string(from: expires), forKey: "CapacitorStorage.racha.signExpires")
        let center = UNUserNotificationCenter.current()
        let remindAt = expires.addingTimeInterval(-24 * 3600)
        let left = expires.timeIntervalSinceNow
        guard left > 0 else { return }
        // Ya queda menos de un día: avisa ya, una sola vez por instalación
        let firedKey = "racha.signExpiryFired"
        let stamp = ISO8601DateFormatter().string(from: expires)
        var fireIn = remindAt.timeIntervalSinceNow
        if fireIn <= 0 {
            if UserDefaults.standard.string(forKey: firedKey) == stamp { return }
            UserDefaults.standard.set(stamp, forKey: firedKey)
            fireIn = 5
        }
        let fmt = DateFormatter()
        fmt.locale = Locale(identifier: "es")
        fmt.dateFormat = "EEEE d 'a las' h:mm a"
        let content = UNMutableNotificationContent()
        content.title = "⏳ Racha vence mañana"
        content.body = "La app deja de abrir el \(fmt.string(from: expires)). Reinstálala con Sideloadly antes para no perder el ritmo (tus datos están en la nube)."
        content.sound = .default
        let trigger = UNTimeIntervalNotificationTrigger(timeInterval: fireIn, repeats: false)
        // Mismo id: al reinstalar (nueva fecha) reemplaza el aviso anterior
        center.add(UNNotificationRequest(identifier: AppDelegate.expiryNotice, content: content, trigger: trigger))
    }

    // MARK: Ciclo de vida

    func application(_ application: UIApplication, didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]?) -> Bool {
        // Notificaciones propias de Racha (resultado de cada SMS): se pide permiso la primera vez que abres la app
        let center = UNUserNotificationCenter.current()
        center.delegate = self
        center.requestAuthorization(options: [.alert, .sound, .badge]) { _, _ in
            DispatchQueue.main.async { self.scheduleExpiryReminder() }
        }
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

/// Pantalla de bloqueo de Racha: ícono con brillo, nombre, tu racha y el botón de Face ID
final class LockView: UIView {
    private static let bg = UIColor(red: 11 / 255, green: 11 / 255, blue: 20 / 255, alpha: 1)
    private static let violet = UIColor(red: 139 / 255, green: 92 / 255, blue: 246 / 255, alpha: 1)
    private static let pink = UIColor(red: 236 / 255, green: 72 / 255, blue: 153 / 255, alpha: 1)
    private static let muted = UIColor(red: 163 / 255, green: 163 / 255, blue: 189 / 255, alpha: 1)

    let button = UIButton(type: .custom)
    private let glow = CAGradientLayer()
    private let buttonGradient = CAGradientLayer()
    private let glowView = UIView()
    private let chip = UILabel()
    private let chipBox = UIView()
    private let bioIcon = UIImageView()
    private let hint = UILabel()

    override init(frame: CGRect) {
        super.init(frame: frame)
        backgroundColor = LockView.bg

        // Brillo violeta → rosa detrás del ícono
        glow.type = .radial
        glow.colors = [LockView.violet.withAlphaComponent(0.55).cgColor, LockView.pink.withAlphaComponent(0.22).cgColor, UIColor.clear.cgColor]
        glow.locations = [0, 0.45, 1]
        glow.startPoint = CGPoint(x: 0.5, y: 0.5)
        glow.endPoint = CGPoint(x: 1, y: 1)
        glowView.layer.addSublayer(glow)
        glowView.isUserInteractionEnabled = false
        glowView.translatesAutoresizingMaskIntoConstraints = false
        addSubview(glowView)

        // Ícono de la app con sombra de color
        let iconShadow = UIView()
        iconShadow.layer.shadowColor = LockView.violet.cgColor
        iconShadow.layer.shadowOpacity = 0.5
        iconShadow.layer.shadowRadius = 24
        iconShadow.layer.shadowOffset = CGSize(width: 0, height: 14)
        let icon = UIImageView(image: UIImage(named: "LockLogo"))
        icon.contentMode = .scaleAspectFill
        icon.layer.cornerRadius = 26
        icon.layer.cornerCurve = .continuous
        icon.clipsToBounds = true
        icon.translatesAutoresizingMaskIntoConstraints = false
        iconShadow.addSubview(icon)

        let name = UILabel()
        name.text = "Racha"
        name.textColor = .white
        name.font = .systemFont(ofSize: 34, weight: .heavy)

        let sub = UILabel()
        sub.text = "Tus finanzas están protegidas"
        sub.textColor = LockView.muted
        sub.font = .systemFont(ofSize: 15, weight: .medium)

        chip.textColor = .white
        chip.font = .systemFont(ofSize: 14, weight: .semibold)
        chip.translatesAutoresizingMaskIntoConstraints = false
        chipBox.backgroundColor = UIColor.white.withAlphaComponent(0.08)
        chipBox.layer.borderColor = UIColor.white.withAlphaComponent(0.1).cgColor
        chipBox.layer.borderWidth = 1
        chipBox.layer.cornerRadius = 17
        chipBox.addSubview(chip)

        let top = UIStackView(arrangedSubviews: [iconShadow, name, sub, chipBox])
        top.axis = .vertical
        top.alignment = .center
        top.spacing = 6
        top.setCustomSpacing(22, after: iconShadow)
        top.setCustomSpacing(24, after: sub)
        top.translatesAutoresizingMaskIntoConstraints = false
        addSubview(top)

        // Abajo: ícono de Face ID, botón con degradado y la alternativa del código
        bioIcon.tintColor = UIColor.white.withAlphaComponent(0.9)
        bioIcon.contentMode = .scaleAspectFit
        bioIcon.preferredSymbolConfiguration = UIImage.SymbolConfiguration(pointSize: 50, weight: .light)

        buttonGradient.colors = [LockView.violet.cgColor, LockView.pink.cgColor]
        buttonGradient.startPoint = CGPoint(x: 0, y: 0.5)
        buttonGradient.endPoint = CGPoint(x: 1, y: 0.5)
        buttonGradient.cornerRadius = 18
        button.layer.insertSublayer(buttonGradient, at: 0)
        button.layer.cornerRadius = 18
        button.layer.shadowColor = LockView.pink.cgColor
        button.layer.shadowOpacity = 0.35
        button.layer.shadowRadius = 16
        button.layer.shadowOffset = CGSize(width: 0, height: 10)
        button.titleLabel?.font = .systemFont(ofSize: 17, weight: .heavy)
        button.setTitleColor(.white, for: .normal)
        button.setTitleColor(UIColor.white.withAlphaComponent(0.7), for: .highlighted)
        button.translatesAutoresizingMaskIntoConstraints = false

        hint.text = "o usa el código de tu iPhone"
        hint.textColor = UIColor(red: 138 / 255, green: 138 / 255, blue: 163 / 255, alpha: 1)
        hint.font = .systemFont(ofSize: 12, weight: .regular)

        let bottom = UIStackView(arrangedSubviews: [bioIcon, button, hint])
        bottom.axis = .vertical
        bottom.alignment = .center
        bottom.spacing = 14
        bottom.translatesAutoresizingMaskIntoConstraints = false
        addSubview(bottom)

        NSLayoutConstraint.activate([
            glowView.centerXAnchor.constraint(equalTo: centerXAnchor),
            glowView.centerYAnchor.constraint(equalTo: top.topAnchor, constant: 70),
            glowView.widthAnchor.constraint(equalToConstant: 560),
            glowView.heightAnchor.constraint(equalToConstant: 560),

            iconShadow.widthAnchor.constraint(equalToConstant: 108),
            iconShadow.heightAnchor.constraint(equalToConstant: 108),
            icon.leadingAnchor.constraint(equalTo: iconShadow.leadingAnchor),
            icon.trailingAnchor.constraint(equalTo: iconShadow.trailingAnchor),
            icon.topAnchor.constraint(equalTo: iconShadow.topAnchor),
            icon.bottomAnchor.constraint(equalTo: iconShadow.bottomAnchor),

            chip.leadingAnchor.constraint(equalTo: chipBox.leadingAnchor, constant: 14),
            chip.trailingAnchor.constraint(equalTo: chipBox.trailingAnchor, constant: -14),
            chip.topAnchor.constraint(equalTo: chipBox.topAnchor, constant: 8),
            chip.bottomAnchor.constraint(equalTo: chipBox.bottomAnchor, constant: -8),

            top.centerXAnchor.constraint(equalTo: centerXAnchor),
            top.centerYAnchor.constraint(equalTo: centerYAnchor, constant: -70),
            top.leadingAnchor.constraint(greaterThanOrEqualTo: leadingAnchor, constant: 24),

            bottom.leadingAnchor.constraint(equalTo: leadingAnchor, constant: 28),
            bottom.trailingAnchor.constraint(equalTo: trailingAnchor, constant: -28),
            bottom.bottomAnchor.constraint(equalTo: safeAreaLayoutGuide.bottomAnchor, constant: -28),
            button.widthAnchor.constraint(equalTo: bottom.widthAnchor),
            button.heightAnchor.constraint(equalToConstant: 56),
        ])
        refresh()
    }

    required init?(coder: NSCoder) { fatalError("init(coder:) no se usa") }

    override func layoutSubviews() {
        super.layoutSubviews()
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        glow.frame = glowView.bounds
        buttonGradient.frame = button.bounds
        CATransaction.commit()
    }

    /// Racha (la deja la web en CapacitorStorage.racha.streak) y el tipo de biometría del teléfono
    func refresh() {
        let days = Int(UserDefaults.standard.string(forKey: "CapacitorStorage.racha.streak") ?? "") ?? 0
        chip.text = "🔥 \(days) \(days == 1 ? "día" : "días") de racha"
        chipBox.isHidden = days <= 0

        let ctx = LAContext()
        _ = ctx.canEvaluatePolicy(.deviceOwnerAuthenticationWithBiometrics, error: nil)
        switch ctx.biometryType {
        case .faceID:
            bioIcon.image = UIImage(systemName: "faceid")
            button.setTitle("Desbloquear con Face ID", for: .normal)
            hint.isHidden = false
        case .touchID:
            bioIcon.image = UIImage(systemName: "touchid")
            button.setTitle("Desbloquear con Touch ID", for: .normal)
            hint.isHidden = false
        default:
            bioIcon.image = UIImage(systemName: "lock.fill")
            button.setTitle("Desbloquear", for: .normal)
            hint.isHidden = true
        }
    }
}
