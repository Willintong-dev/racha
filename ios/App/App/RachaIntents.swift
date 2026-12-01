import AppIntents
import Foundation
import UserNotifications

/// Acción de Atajos "Registrar SMS en Racha": aparece sola en la app Atajos al instalar Racha (no hay que
/// armar ningún atajo). La automatización "Al recibir un mensaje" le pasa el SMS y esta acción lo manda a
/// la Edge Function `ingest-sms` con el código personal que la app guardó (Capacitor Preferences →
/// UserDefaults con el prefijo "CapacitorStorage.").
@available(iOS 16.0, *)
struct RegistrarSmsIntent: AppIntent {
    static let title: LocalizedStringResource = "Registrar SMS en Racha"
    static let description = IntentDescription("Lee el SMS del banco y registra el gasto o ingreso en Racha.")
    static let openAppWhenRun: Bool = false

    @Parameter(title: "Mensaje")
    var mensaje: String

    func perform() async throws -> some IntentResult & ReturnsValue<String> & ProvidesDialog {
        let defaults = UserDefaults.standard
        guard
            let token = defaults.string(forKey: "CapacitorStorage.sms.token"), !token.isEmpty,
            let endpoint = defaults.string(forKey: "CapacitorStorage.sms.endpoint"),
            let url = URL(string: endpoint)
        else {
            let msg = "Abre Racha → Registro desde SMS y actívalo"
            return .result(value: msg, dialog: IntentDialog(stringLiteral: msg))
        }

        var request = URLRequest(url: url)
        request.httpMethod = "POST"
        request.timeoutInterval = 20
        request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.httpBody = try JSONSerialization.data(withJSONObject: ["text": mensaje])

        let msg: String
        var status = "error"
        do {
            let (data, _) = try await URLSession.shared.data(for: request)
            let json = try? JSONSerialization.jsonObject(with: data) as? [String: Any]
            msg = (json?["message"] as? String) ?? "Racha recibió el SMS"
            status = (json?["status"] as? String) ?? "error"
        } catch {
            msg = "Sin conexión: el SMS no se registró"
        }
        await RachaNotifier.post(status: status, message: msg)
        return .result(value: msg, dialog: IntentDialog(stringLiteral: msg))
    }
}

/// Notificación propia de Racha con el resultado del SMS (local: la crea el iPhone, no necesita servidor ni cuenta paga).
/// Registrado → "✓ Registrado"; por revisar → "🕓 SMS por revisar" (al tocarla abre la revisión); error → "Racha no pudo registrar".
/// Ignorados (publicidad, OTP) y duplicados no avisan.
enum RachaNotifier {
    static func post(status: String, message: String) async {
        let title: String
        var body = message
        switch status {
        case "created":
            title = "✓ Registrado en Racha"
            if body.hasPrefix("✓ ") { body = String(body.dropFirst(2)) }
        case "pending":
            title = "🕓 SMS por revisar"
            body = body.replacingOccurrences(of: "📩 Por revisar: ", with: "")
        case "error":
            title = "Racha no pudo registrar el SMS"
        default:
            return
        }
        let center = UNUserNotificationCenter.current()
        let settings = await center.notificationSettings()
        guard settings.authorizationStatus == .authorized || settings.authorizationStatus == .provisional else { return }
        let content = UNMutableNotificationContent()
        content.title = title
        content.body = body
        content.sound = .default
        if status == "pending" { content.userInfo = ["open": "review"] }
        let request = UNNotificationRequest(identifier: UUID().uuidString, content: content, trigger: nil)
        try? await center.add(request)
    }
}

/// Hace que la acción aparezca en Atajos sin que el usuario tenga que hacer nada.
@available(iOS 16.0, *)
struct RachaShortcuts: AppShortcutsProvider {
    static var appShortcuts: [AppShortcut] {
        AppShortcut(intent: RegistrarSmsIntent(), phrases: ["Registrar SMS en \(.applicationName)"])
    }
}
