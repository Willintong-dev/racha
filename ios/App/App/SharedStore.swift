import Foundation

/// Datos que la app le pasa al widget por un App Group (los dos lo leen; este archivo se compila en ambos).
/// Sideloadly puede renombrar el grupo al firmar con un Apple ID gratis, así que el nombre real se lee del perfil
/// de aprovisionamiento que trae cada uno (embedded.mobileprovision); si no hay, se usa el nombre original.
enum SharedStore {
    static let fallbackGroup = "group.app.racha.finanzas"
    static let widgetKey = "racha.widget"

    static let group: String = groupsFromProfile().first ?? fallbackGroup

    static var defaults: UserDefaults? { UserDefaults(suiteName: group) }

    /// ¿iOS nos dio acceso al grupo? (si no, el widget no puede ver los datos de la app)
    static var hasContainer: Bool {
        FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: group) != nil
    }

    static func groupsFromProfile() -> [String] {
        guard let url = Bundle.main.url(forResource: "embedded", withExtension: "mobileprovision"),
              let data = try? Data(contentsOf: url),
              let start = data.range(of: Data("<?xml".utf8)),
              let end = data.range(of: Data("</plist>".utf8), in: start.lowerBound..<data.endIndex) else { return [] }
        let plistData = data.subdata(in: start.lowerBound..<end.upperBound)
        guard let plist = try? PropertyListSerialization.propertyList(from: plistData, format: nil) as? [String: Any],
              let ent = plist["Entitlements"] as? [String: Any],
              let groups = ent["com.apple.security.application-groups"] as? [String] else { return [] }
        return groups
    }
}
