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

// CapBoardAskSubmission is the capability "board_ask_submission/1" in Hello.extra_capabilities (task #29726, Hub #384185): on this Coral a typed answer to a board question, POST /api/board/{project}/asks/{id}/answer,
// takes an optional submission_id (one per draft, a retry gets the first reply back and writes nothing: 200, and 409 already_answered / key_reuse / ask_closed) and an optional expected_round (the ask's round, "round" in
// its payload, 0 when absent; a reopened question refuses an answer written for an earlier round: 409 stale_round, nothing written). A Coral without it ignores a submission_id it was sent. No route or tier changed.
// It is sent in extra_capabilities, never in the first 16 (#29491).
const CapBoardAskSubmission = "board_ask_submission/1"

// CapOperatorAuthRequest is the capability "operator_auth_request/1" in Hello.extra_capabilities (task #30181, goal #533): on this Coral a team's worker can file a scoped, single-use authorization request, and the
// Hub owner (or a server collaborator) can list the pending ones and decide one on its card: GET /api/board/{project}/auth-requests and POST /api/board/{project}/auth-requests/{id}/decide (an owner route,
// {decision, scope_digest}; 409 scope_changed / expired / already_decided / closed, 403 owner_only for anyone else). Creating, using and withdrawing a request are the worker's own routes and are never forwarded. A Coral
// without it has neither route, so a Hub must not draw the card. It is sent in extra_capabilities, never in the first 16 (#29491).
const CapOperatorAuthRequest = "operator_auth_request/1"

// CapServerCollabImageUpload is the capability "server_collab_image_upload/1" in Hello.extra_capabilities (task #29749, Hub #29747): on this Coral a server collaborator's picture for a question's answer
// (POST /api/agent-asks/{id}/images) or for a team's question or goal (POST /api/board/{project}/goal-images) is stored as theirs (uploader collab:<id>, role collaborator, uploaded_by collaborator) and is a row of the
// Operator's Activity under collab:<id> (ask_image, goal_image), without the picture's bytes, name or digest; the owner's picture is stored as the Operator's and writes no collaborator row. No route or tier changed.
// It is sent in extra_capabilities, never in the first 16 (#29491).
const CapServerCollabImageUpload = "server_collab_image_upload/1"

// CapChatPersonNames is the capability "chat_person_names/1" in Hello.extra_capabilities (task #29611): a chat row and a human_input frame for a person's dashboard carry person_name, person_from, person_kind and person_n
// beside person (the Hub-safe fields of GET /api/people; person_from is a fixed text of the kind).
const CapChatPersonNames = "chat_person_names/1"
