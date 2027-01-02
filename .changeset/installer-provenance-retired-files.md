---
type: Fixed
pr: 16
---
**Installer manifests now record build provenance without adopting edited destination bytes.** Retired manifest entries are removed, Git source discovery is isolated from inherited repository selectors, and native installer filesystem behavior is preserved. (#16)
