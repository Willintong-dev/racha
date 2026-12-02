# Agrega el widget (RachaWidget) al proyecto de Xcode durante la compilación en GitHub (no hay Mac para hacerlo a
# mano). Se corre desde ios/App:  ruby ../scripts/add_widget.rb
require 'xcodeproj'

proj = Xcodeproj::Project.open('App.xcodeproj')
abort('El proyecto ya tiene RachaWidget') if proj.targets.any? { |t| t.name == 'RachaWidget' }
app = proj.targets.find { |t| t.name == 'App' } or abort('No encontré el target App')
version = app.build_configurations.first.build_settings['MARKETING_VERSION'] || '1.0'

w = proj.new_target(:app_extension, 'RachaWidget', :ios, '14.0', nil, :swift)
w.build_configurations.each do |c|
  s = c.build_settings
  s['PRODUCT_BUNDLE_IDENTIFIER'] = 'app.racha.finanzas.widget'
  s['PRODUCT_NAME'] = '$(TARGET_NAME)'
  s['INFOPLIST_FILE'] = 'RachaWidget/Info.plist'
  s['GENERATE_INFOPLIST_FILE'] = 'NO'
  s['SWIFT_VERSION'] = '5.0'
  s['TARGETED_DEVICE_FAMILY'] = '1,2'
  s['MARKETING_VERSION'] = version
  s['SKIP_INSTALL'] = 'YES'
  s['APPLICATION_EXTENSION_API_ONLY'] = 'YES'
  s['LD_RUNPATH_SEARCH_PATHS'] = ['$(inherited)', '@executable_path/Frameworks', '@executable_path/../../Frameworks']
end

group = proj.main_group.new_group('RachaWidget', 'RachaWidget')
widget_src = group.new_reference('RachaWidget.swift')
group.new_reference('Info.plist')
w.add_file_references([widget_src])

# El lector del grupo compartido se compila en la app y en el widget
shared = proj.main_group['App'].new_reference('SharedStore.swift')
app.add_file_references([shared])
w.add_file_references([shared])

w.add_system_frameworks(%w[WidgetKit SwiftUI])

app.add_dependency(w)
embed = app.new_copy_files_build_phase('Embed Foundation Extensions')
embed.symbol_dst_subfolder_spec = :plug_ins
bf = embed.add_file_reference(w.product_reference, true)
bf.settings = { 'ATTRIBUTES' => ['RemoveHeadersOnCopy'] }

proj.save
puts "Widget agregado (versión #{version})"
