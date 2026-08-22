export function loadPackerPlugin() {
  const hash = window.location.hash;
  if (hash.startsWith('#packer')) {
    let pluginUrl = '/plugin.js'; // Default for local hosting
    if (hash.startsWith('#packer=')) {
      pluginUrl = `${hash.split('=')[1]}/plugin.js`;
    }
    console.log(`Injecting Packer Plugin from: ${pluginUrl}`);
    const script = document.createElement('script');
    script.src = pluginUrl;
    script.onerror = () => console.error('Failed to load plugin from', pluginUrl);
    document.body.appendChild(script);
  }
}
