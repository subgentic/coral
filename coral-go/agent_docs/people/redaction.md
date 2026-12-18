# Understand what token hiding covers

## Use it as one protection

Coral can recognise and hide some credentials in certain output. Matching rules help reduce exposure; they cannot guarantee that every secret is found. Avoid putting credentials into material you intend to share.

![Overview: understand what token hiding covers](img/redaction-overview.svg)

## Check the effective access tier

For eligible output through Coral Hub, token hiding depends on the effective View tier and the token-hiding switch. People with Interact or Launch access may see raw output because those permissions allow more than viewing.

## Read the control’s scope

The picture shows the Hub token-hiding control. It does not promise to clean every file: artifact content is exempt from that output filter. A terminal stream can also expose part of a credential arriving a character at a time.

![Coral Hub settings showing Hide tokens from view-only hub users](img/redaction-screen.webp)

## Inspect before sharing

Check the actual artifact or excerpt yourself. Local credential checks and Hub output filtering have different callers and rules. Use the Agent page to understand the exact formats, limits and exceptions that apply.

For the details, switch to Agent.
