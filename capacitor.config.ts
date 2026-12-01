import type { CapacitorConfig } from '@capacitor/cli'

/**
 * App nativa (iOS) con Capacitor: envuelve la misma app web (carpeta dist) en una app de verdad.
 * El .ipa lo compila GitHub Actions (.github/workflows/ios.yml) y se instala con Sideloadly.
 */
const config: CapacitorConfig = {
  appId: 'app.racha.finanzas',
  appName: 'Racha',
  webDir: 'dist',
  backgroundColor: '#0b0b14',
  ios: {
    // La app ya respeta las zonas seguras (viewport-fit=cover + env(safe-area-inset-*))
    contentInset: 'never',
    backgroundColor: '#0b0b14',
    scheme: 'Racha',
  },
}

export default config
