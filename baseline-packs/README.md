# Granular Microsoft baseline packs

Each folder contains one version of a Microsoft security baseline, split into unassigned policy JSON files. These are generated from Microsoft's template defaults; they are not Microsoft-published policies.

Review the folder's `manifest.md` before importing. It lists every policy, counts source settings and reports any settings that could not be converted safely. An exception means the pack is incomplete. `index.json` at this level summarizes all packs; a status other than `ready` means generation did not finish.

In [Intune Management by Micke K](https://github.com/Micke-K/IntuneManagement), select an individual baseline folder and import its policy JSON files using the **Settings Catalog** object type. Some files use Endpoint Security templates through that same API. Do not select the root or `reports` folder for import. Import behavior and portal placement have not been verified against a live tenant.

Names use `MS - Win - D/U - [baseline family] - topic - version`. For example:

- `MS - Win - D - BitLocker - 26H2`
- `MS - Win - D - W365 - Windows Firewall - 24H1`
- `MS - Win - U - W365 - Microsoft Edge - 24H1`

`D` and `U` describe the recommended device or user target, not an assignment. Some `D` policies contain a mixed-scope Spotlight dependency that cannot be separated without changing the setting tree. Targeting devices applies its user settings to all users on those devices; see [Microsoft's scope guidance](https://learn.microsoft.com/en-us/intune/device-configuration/settings-catalog/). These policies are noted in the manifests and policy descriptions. No assignments are included. Review the settings, prerequisites, licensing, applicability, and existing policies before assigning them to a pilot group. Different baseline packs are alternatives, not a recommendation to deploy all of them together.

Endpoint Security is preferred where the captured profile and its setting definitions support the complete value tree; otherwise a Settings Catalog policy is used when available. Some settings cannot be mapped safely and are listed in the manifest instead of being silently dropped.

Settings Catalog policies group related settings into broad areas such as Internet Explorer, identity, network security and auditing, or by Office application. Endpoint Security profiles remain separate. Device and user settings are kept separate except for the mixed-scope Spotlight dependency, which is included in a device-targeted policy.

The HoloLens password policies include their available settings, but omit `AllowIdleReturnWithoutPassword`: Graph does not return its Settings Catalog definition. The exception is listed in the manifest and policy description; review this missing HoloLens-only CSP setting separately.

Refreshes preserve existing topic mappings. For newly discovered settings without a mapping, DeepSeek is asked to prefer an existing broad topic, using only public catalog names, IDs, and category paths; it does not determine values, scope, or Endpoint Security eligibility. Missing or invalid suggestions are reported as exceptions.

The daily refresh regenerates packs for the baseline versions returned by Graph. The site builds a ZIP for each pack from these files during `npm run dev` or `npm run build`.
