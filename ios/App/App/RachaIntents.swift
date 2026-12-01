import AppIntents
import Foundation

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
        do {
            let (data, _) = try await URLSession.shared.data(for: request)
            let json = try? JSONSerialization.jsonObject(with: data) as? [String: Any]
            msg = (json?["message"] as? String) ?? "Racha recibió el SMS"
        } catch {
            msg = "Racha: sin conexión, el SMS no se registró"
        }
        return .result(value: msg, dialog: IntentDialog(stringLiteral: msg))
    }
}

/// Hace que la acción aparezca en Atajos sin que el usuario tenga que hacer nada.
@available(iOS 16.0, *)
struct RachaShortcuts: AppShortcutsProvider {
    static var appShortcuts: [AppShortcut] {
        AppShortcut(intent: RegistrarSmsIntent(), phrases: ["Registrar SMS en \(.applicationName)"])
    }
}
