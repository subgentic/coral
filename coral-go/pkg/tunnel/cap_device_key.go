package tunnel

// CapDeviceKey is the capability "device_key/1" in Hello.Capabilities (#16726, agreed with coral-hub: singular, name/version): this Coral has a device key and knows what the Hub does with it. It is said only when
// both are true, so a build with part of the feature never claims it (ClientOptions.DeviceKey).
const CapDeviceKey = "device_key/1"

// CapTrustPreviewSigned is the capability "trust_preview_signed/1" in Hello.extra_capabilities (task #29582, Hub #29581): this Coral refuses a Hub's PUT /api/artifacts/{id}/trust-preview that carries no verified device
// signature (403 device_required) whether or not hub_require_trusted_device is on; the DELETE keeps the switch's rule. A Coral without it (v2.1.8 to v2.2.12) does that only with the switch on, so the Hub offers
// "Run scripts" unsigned-safe only where it reads this. It is sent in extra_capabilities, never in the first 16 (#29491).
const CapTrustPreviewSigned = "trust_preview_signed/1"

// CapPeopleSelfNameID is the capability "people_self_name_id/1" in Hello.extra_capabilities (task #29631, Hub #382644): on this Coral a Coral Hub person names themselves with PUT /api/people/me/name, keyed by the
// versioned 128-bit person id the Hub stamps (hub-person-v1-<32 hex>) and signed with the relayed kind person-self-name-id (v4); GET /api/people/me and GET /api/people answer that name, with the name rules of #29611
// (no address, no reserved role, no agent's or another person's name; a name the person at this computer set is not replaced: 409 name_set_here; five writes an hour; 409 too_many_people at the row caps). A request with
// no valid person id is 403 person_id_required: the 8-hex label is never a fallback. No route or tier changed. It replaces people_self_name_hub/1, which was never released.
const CapPeopleSelfNameID = "people_self_name_id/1"

// CapChatPersonNames is the capability "chat_person_names/1" in Hello.extra_capabilities (task #29611): a chat row and a human_input frame for a person's dashboard carry person_name, person_from, person_kind and person_n
// beside person (the Hub-safe fields of GET /api/people; person_from is a fixed text of the kind).
const CapChatPersonNames = "chat_person_names/1"

// CapPairingPersonBound is the capability "pairing_person_bound/1" in Hello.extra_capabilities ONLY (task #29671, Hub #383168; never in the first 16 Capabilities): on this Coral the ok answer of POST /api/device-keys/pair
// carries link, person_bound and bind_mac, and person_commit when person_bound is true. person_bound says the key this pairing stored holds the person the Hub stamped (an owner pairing only; a guest, a label mismatch, a
// key already listed, an unstamped pairing or an old Hub's stamp is false); bind_mac and person_commit are MACs under the pairing's fragment secret, so only the browser can check them. The raw person id is never sent.
// It is a pairing-time signal, not whether the key is valid now: PUT /api/people/me/name revalidates on every write. It is separate from people_self_name_id/1.
const CapPairingPersonBound = "pairing_person_bound/1"
