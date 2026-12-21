// ArgusView Connector Plugin Starter Template (apiVersion: 1).
// Copy this folder, update manifest.json, and implement connect() + listCameras().
// Run `node ../harness.mjs .` to validate before importing into ArgusView.

module.exports = {
  setupSchema() {
    return [
      { name: 'label', type: 'text', label: 'Source name', placeholder: 'My Cloud Cams', required: false },
      { name: 'email', type: 'email', label: 'Account email', placeholder: 'you@example.com', required: true },
      { name: 'password', type: 'password', label: 'Account password', required: true, secret: true }
    ]
  },

  async connect(instanceId, config, secrets) {
    if (!config.email || !config.password) {
      return { status: 'error', message: 'Enter your email and password.' }
    }
    // Store only renewable tokens in ArgusView's encrypted DPAPI SecretStore (never save raw passwords).
    await secrets.set('refreshToken', 'demo-token-' + instanceId)
    return { status: 'connected' }
  },

  async listCameras(instanceId, secrets, label) {
    if (!secrets.get('refreshToken')) throw new Error('Account disconnected. Reconnect in Settings.')
    return [
      {
        key: 'front-door',
        name: 'Front Door (Battery)',
        sourceName: label || 'Starter Example',
        streams: [
          { label: 'HD', transport: 'webrtc', address: 'webrtc://127.0.0.1:1984/api/webrtc?src=front', username: '', password: '' }
        ],
        capabilities: {
          continuousStream: false,
          localAiSupported: false,
          dvrSupported: false,
          audio: true,
          cloudHistory: false,
          pushEvents: true
        }
      }
    ]
  },

  async fetchSnapshot(_instanceId, _cameraKey, _secrets) {
    // Return a data:image/jpeg;base64,... string for sleeping battery cameras, or null.
    return null
  },

  async disconnect() {}
}
