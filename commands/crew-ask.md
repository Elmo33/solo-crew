---
description: Route a request to a specific solo-crew agent, e.g. /crew-ask legal review our cookie banner
argument-hint: <role> <request>
---
The first word of the arguments is a solo-crew role (chief-of-staff, product-manager, architect, engineer, qa, devops, security, designer, marketing, content, legal, finance, support; accept obvious short forms like pm, dev, ops, sec, ux, cos). The rest is the request.

Delegate the request to that agent, unchanged. If the role isn't recognised, pick the closest one and say which.

Arguments: $ARGUMENTS
