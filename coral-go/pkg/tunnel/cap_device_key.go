package tunnel

// CapDeviceKey is the capability "device_key/1" in Hello.Capabilities (#16726, agreed with coral-hub: singular, name/version): this Coral has a device key and knows what the Hub does with it. It is said only when
// both are true, so a build with part of the feature never claims it (ClientOptions.DeviceKey).
const CapDeviceKey = "device_key/1"

// CapTrustPreviewSigned is the capability "trust_preview_signed/1" in Hello.extra_capabilities (task #29582, Hub #29581): this Coral refuses a Hub's PUT /api/artifacts/{id}/trust-preview that carries no verified device
// signature (403 device_required) whether or not hub_require_trusted_device is on; the DELETE keeps the switch's rule. A Coral without it (v2.1.8 to v2.2.12) does that only with the switch on, so the Hub offers
// "Run scripts" unsigned-safe only where it reads this. It is sent in extra_capabilities, never in the first 16 (#29491).
const CapTrustPreviewSigned = "trust_preview_signed/1"
