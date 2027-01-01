# Intune Settings Catalog Viewer

The viewer describes what Intune can manage and compares the values that baseline authors recommend and policies specify.

## Language

### Settings and compliance

**Setting Definition**:
A description of a setting in the Intune Settings Catalog, including where it applies and which values it accepts.

**Setting Usage**:
A purpose for which Intune supports a **Setting Definition**. A single definition can support both configuration and compliance.

**Catalog Compliance Setting**:
A setting whose **Setting Definition** supports compliance checks.
_Avoid_: Compliance setting when the policy model is unclear

**Classic Compliance Setting**:
A built-in property of a platform-specific Intune compliance policy, such as the Windows requirement for a TPM.
_Avoid_: Catalog Compliance Setting

**Configured Value**:
The value a policy specifies for a setting. It can differ from the **Baseline Default**.

### Baselines

**Microsoft Security Baseline**:
A template of security settings and recommended values published by Microsoft.
_Avoid_: Baseline when the source is unclear

**Baseline Family**:
All releases of the same **Microsoft Security Baseline**.

**Baseline Version**:
One published release within a **Baseline Family**.

**Baseline Default**:
The value Microsoft recommends for a setting in a particular **Baseline Version**.

**OpenIntuneBaseline (OIB)**:
A community project that publishes versioned collections of Intune policies. Each release can change both the policies and their configured values.

### Policy packs

**Policy Pack**:
A collection of Intune policies distributed together for import.

**Baseline Pack**:
A **Policy Pack** that splits a **Microsoft Security Baseline** into separate policies.

**Community Pack**:
A **Policy Pack** contributed by a community author.

**Community Pack Policy Summary**:
A description of one policy in a **Community Pack** that gives its name, platform, technologies, kind and setting count. The count includes nested settings and is zero for Windows Update policies.

**Setting Overlap**:
Two or more policies being combined specify the same setting. Matching values still count as an overlap.

**Setting Conflict**:
A **Setting Overlap** that requires a choice between competing values, such as one policy enabling a setting and another disabling it.
_Avoid_: Conflict for every overlap

**Merge Blocker**:
An incompatibility between policies that prevents a safe merge regardless of which **Configured Values** are chosen. The policies can still be compared.
