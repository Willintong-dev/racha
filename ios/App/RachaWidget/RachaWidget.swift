import WidgetKit
import SwiftUI

/// Lo que la web deja en "racha.widget" (src/lib/widget.ts) y AppDelegate copia al App Group
struct RachaData: Decodable {
    let remaining: Double?
    let todayLimit: Double?
    let streak: Int
    let duePending: Double?
    let currency: String
    var budget: Double? = nil
    var totalOut: Double? = nil
    var spentToday: Double? = nil
}

/// Barra como la de la app: violeta→rosa, roja si te pasaste
struct Bar: View {
    let value: Double
    let total: Double

    var body: some View {
        let ratio = total > 0 ? min(max(value / total, 0), 1) : (value > 0 ? 1 : 0)
        let over = value > total + 0.005
        GeometryReader { g in
            ZStack(alignment: .leading) {
                Capsule().fill(Color.white.opacity(0.12))
                // iOS 14: sin AnyShapeStyle, dos ramas
                if over {
                    Capsule().fill(Color.red).frame(width: g.size.width)
                } else {
                    Capsule()
                        .fill(LinearGradient(gradient: Gradient(colors: [violet, pink]), startPoint: .leading, endPoint: .trailing))
                        .frame(width: max(ratio > 0 ? 6 : 0, g.size.width * ratio))
                }
            }
        }
        .frame(height: 6)
    }
}

struct RachaEntry: TimelineEntry {
    let date: Date
    let data: RachaData?
    let group: String
    let hasContainer: Bool
}

struct RachaProvider: TimelineProvider {
    func load() -> RachaEntry {
        var data: RachaData?
        if let s = SharedStore.defaults?.string(forKey: SharedStore.widgetKey), let d = s.data(using: .utf8) {
            data = try? JSONDecoder().decode(RachaData.self, from: d)
        }
        return RachaEntry(date: Date(), data: data, group: SharedStore.group, hasContainer: SharedStore.hasContainer)
    }

    func placeholder(in context: Context) -> RachaEntry {
        RachaEntry(date: Date(), data: RachaData(remaining: 1490, todayLimit: 64, streak: 12, duePending: 462, currency: "QAR"), group: "", hasContainer: true)
    }

    func getSnapshot(in context: Context, completion: @escaping (RachaEntry) -> Void) {
        completion(context.isPreview ? placeholder(in: context) : load())
    }

    func getTimeline(in context: Context, completion: @escaping (Timeline<RachaEntry>) -> Void) {
        completion(Timeline(entries: [load()], policy: .after(Date().addingTimeInterval(30 * 60))))
    }
}

private let bg = Color(red: 11 / 255, green: 11 / 255, blue: 20 / 255)
private let violet = Color(red: 139 / 255, green: 92 / 255, blue: 246 / 255)
private let muted = Color(red: 163 / 255, green: 163 / 255, blue: 189 / 255)
private let pink = Color(red: 236 / 255, green: 72 / 255, blue: 153 / 255)

private func money(_ n: Double) -> String {
    let f = NumberFormatter()
    f.numberStyle = .decimal
    f.maximumFractionDigits = 0
    return f.string(from: NSNumber(value: n.rounded())) ?? "\(Int(n))"
}

struct RachaWidgetView: View {
    let entry: RachaEntry

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            if let d = entry.data {
                HStack {
                    Text("Te quedan").font(.caption2).foregroundColor(muted)
                    Spacer(minLength: 0)
                    Text("🔥 \(d.streak)").font(.system(size: 13, weight: .heavy)).foregroundColor(.white)
                }
                if let r = d.remaining {
                    Text("\(d.currency) \(money(r))").font(.system(size: 20, weight: .heavy)).foregroundColor(r < 0 ? .red : .white)
                        .minimumScaleFactor(0.6).lineLimit(1)
                }
                // Barra del mes: lo que salió de lo que había para gastar
                if let out = d.totalOut, let b = d.budget {
                    Bar(value: out, total: b)
                    Text("Salió \(money(out)) de \(money(b))").font(.system(size: 9)).foregroundColor(muted).lineLimit(1).minimumScaleFactor(0.7)
                }
                Spacer(minLength: 0)
                // Barra de hoy: lo gastado frente al límite
                if let l = d.todayLimit {
                    let spent = d.spentToday ?? 0
                    HStack {
                        Text("Hoy").font(.caption2.weight(.semibold)).foregroundColor(.white)
                        Spacer(minLength: 0)
                        Text("\(money(spent)) / \(money(l))").font(.caption2.weight(.semibold)).foregroundColor(spent > l + 0.005 ? .red : violet)
                    }
                    Bar(value: spent, total: l)
                }
            } else {
                Text("🔥 Racha").font(.system(size: 20, weight: .heavy)).foregroundColor(.white)
                Spacer(minLength: 0)
                Text("Abre Racha para ver tus datos").font(.caption).foregroundColor(.white)
                // Diagnóstico de la prueba: dice si iOS le dio el grupo compartido al widget
                Text(entry.hasContainer ? "Grupo OK" : "Sin grupo: \(entry.group)").font(.system(size: 9)).foregroundColor(muted)
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .leading)
        .widgetBackground()
    }
}

extension View {
    @ViewBuilder func widgetBackground() -> some View {
        if #available(iOSApplicationExtension 17.0, *) {
            containerBackground(bg, for: .widget)
        } else {
            padding().background(bg)
        }
    }
}

struct RachaWidget: Widget {
    var body: some WidgetConfiguration {
        StaticConfiguration(kind: "RachaWidget", provider: RachaProvider()) { entry in
            RachaWidgetView(entry: entry)
        }
        .configurationDisplayName("Racha")
        .description("Tu racha, lo que te queda y tu límite de hoy.")
        .supportedFamilies([.systemSmall])
    }
}

@main
struct RachaWidgetBundle: WidgetBundle {
    var body: some Widget {
        RachaWidget()
    }
}
