# Contributing to solo-crew

Thanks for helping. Two small rules keep the project's ownership clear, so it can stay open source **and** be licensed, sold or offered commercially later without anyone having to track down contributors.

## 1. Sign the Contributor License Agreement (once)

Before your first pull request is merged, agree to the [CLA](CLA.md). Do it by adding this line to your first pull request's description:

> I have read the solo-crew CLA (CLA.md) and agree to it for this and all my future contributions.

In short, the CLA says you keep the copyright to what you wrote, you have the right to contribute it, and you give the project owner a broad license to use it, including under other licenses. Without this, the owner couldn't relicense or sell the project without your separate permission.

## 2. Sign off every commit (DCO)

Every commit needs a `Signed-off-by` line certifying the [Developer Certificate of Origin](https://developercertificate.org/), meaning you wrote the code or have the right to submit it:

```bash
git commit -s -m "Fix the thing"
```

## What not to contribute

- Code you copied from somewhere whose license you can't name, or anything under GPL/AGPL or other copyleft licenses (it would change what solo-crew can be).
- Secrets, real customer data, or anyone's personal data in tests, fixtures or screenshots.
- New dependencies that aren't MIT, ISC, BSD or Apache-2.0 licensed without asking first. `npm run licenses` checks this.

## Before opening a pull request

```bash
npm test          # all tests must pass
npm run licenses  # dependency licenses must be on the allow list
```

Security issues: please follow [SECURITY.md](SECURITY.md) instead of opening a public issue.
