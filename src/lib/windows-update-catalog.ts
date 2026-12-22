import { sanitizeWindowsUpdatePolicy, WUFB_POLICY_TYPE, type WindowsUpdatePolicyType } from './windows-update-policy';

export type WindowsUpdateFamily = 'WUfB' | 'Autopatch' | 'Hotpatch';

export interface WindowsUpdateField {
  name: string;
  label?: string;
  type: string;
  description: string;
  options?: string[];
  minimum?: number;
  maximum?: number;
  maxItems?: number;
  expectedItems?: number;
  itemOdataType?: string;
  children?: WindowsUpdateField[];
  docsUrl?: string;
  readOnly?: boolean;
  deploymentOnly?: boolean;
}

export interface WindowsUpdateTemplate {
  resourceType: WindowsUpdatePolicyType;
  name: string;
  family: WindowsUpdateFamily;
  alsoIn?: WindowsUpdateFamily[];
  description: string;
  docsUrl: string;
  fields: WindowsUpdateField[];
}

const graphDocs = 'https://learn.microsoft.com/en-us/graph/api/resources/';

const wufbFields: WindowsUpdateField[] = [
  { name: 'deliveryOptimizationMode', type: 'windowsDeliveryOptimizationMode', description: 'Controls how Windows devices download updates and share content with peers.', options: ['userDefined', 'httpOnly', 'httpWithPeeringNat', 'httpWithPeeringPrivateGroup', 'httpWithInternetPeering', 'simpleDownload', 'bypassMode'] },
  { name: 'prereleaseFeatures', type: 'prereleaseFeatures', description: 'Controls whether pre-release Windows features and experiments are allowed.', options: ['userDefined', 'settingsOnly', 'settingsAndExperimentations', 'notAllowed'] },
  { name: 'automaticUpdateMode', type: 'automaticUpdateMode', description: 'Controls how and when automatic updates are installed and restarted.', options: ['userDefined', 'notifyDownload', 'autoInstallAtMaintenanceTime', 'autoInstallAndRebootAtMaintenanceTime', 'autoInstallAndRebootAtScheduledTime', 'autoInstallAndRebootWithoutEndUserControl', 'windowsDefault'] },
  { name: 'microsoftUpdateServiceAllowed', type: 'Boolean', description: 'Allows devices to receive updates from Microsoft Update in addition to Windows Update.' },
  { name: 'driversExcluded', type: 'Boolean', description: 'Excludes driver updates from Windows Update.' },
  {
    name: 'installationSchedule',
    type: 'windowsUpdateInstallScheduleType',
    description: 'Configures the scheduled installation day and time.',
    itemOdataType: 'microsoft.graph.windowsUpdateScheduledInstall',
    children: [
      { name: 'scheduledInstallDay', label: 'Scheduled install day', type: 'weeklySchedule', description: 'Day of the week to install updates.', options: ['userDefined', 'everyday', 'sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'] },
      { name: 'scheduledInstallTime', label: 'Scheduled install time', type: 'TimeOfDay', description: 'Time of day to install updates.' },
    ],
  },
  { name: 'qualityUpdatesDeferralPeriodInDays', type: 'Int32', description: 'Defers quality updates by this many days.', minimum: 0, maximum: 30 },
  { name: 'featureUpdatesDeferralPeriodInDays', type: 'Int32', description: 'Defers feature updates by this many days.', minimum: 0, maximum: 365 },
  { name: 'qualityUpdatesPaused', type: 'Boolean', description: 'Pauses quality updates for up to 35 days.' },
  { name: 'featureUpdatesPaused', type: 'Boolean', description: 'Pauses feature updates for up to 35 days.' },
  { name: 'qualityUpdatesPauseExpiryDateTime', type: 'DateTimeOffset', description: 'Expiry date of the quality update pause.', readOnly: true },
  { name: 'featureUpdatesPauseExpiryDateTime', type: 'DateTimeOffset', description: 'Expiry date of the feature update pause.', readOnly: true },
  { name: 'businessReadyUpdatesOnly', type: 'windowsUpdateType', description: 'Selects the update branch offered to devices.', options: ['userDefined', 'all', 'businessReadyOnly', 'windowsInsiderBuildFast', 'windowsInsiderBuildSlow', 'windowsInsiderBuildRelease'] },
  { name: 'skipChecksBeforeRestart', type: 'Boolean', description: 'Skips restart checks such as battery level, user presence, presentation mode, or game mode.' },
  { name: 'updateWeeks', type: 'windowsUpdateForBusinessUpdateWeeks', description: 'Schedules update installation for selected weeks of the month.', options: ['userDefined', 'firstWeek', 'secondWeek', 'thirdWeek', 'fourthWeek', 'everyWeek', 'unknownFutureValue'] },
  { name: 'qualityUpdatesPauseStartDate', type: 'Date', description: 'Start date of the quality update pause.', readOnly: true },
  { name: 'featureUpdatesPauseStartDate', type: 'Date', description: 'Start date of the feature update pause.', readOnly: true },
  { name: 'featureUpdatesRollbackWindowInDays', type: 'Int32', description: 'Days after a feature update during which rollback is available.', minimum: 2, maximum: 60 },
  { name: 'qualityUpdatesWillBeRolledBack', type: 'Boolean', description: 'Rolls back quality updates on the next device check-in.' },
  { name: 'featureUpdatesWillBeRolledBack', type: 'Boolean', description: 'Rolls back feature updates on the next device check-in.' },
  { name: 'qualityUpdatesRollbackStartDateTime', type: 'DateTimeOffset', description: 'Start time of the quality update rollback.', readOnly: true },
  { name: 'featureUpdatesRollbackStartDateTime', type: 'DateTimeOffset', description: 'Start time of the feature update rollback.', readOnly: true },
  { name: 'engagedRestartDeadlineInDays', type: 'Int32', description: 'Days before a pending restart is scheduled outside active hours.', minimum: 2, maximum: 30 },
  { name: 'engagedRestartSnoozeScheduleInDays', type: 'Int32', description: 'Days users can snooze engaged-restart reminders.', minimum: 1, maximum: 3 },
  { name: 'engagedRestartTransitionScheduleInDays', type: 'Int32', description: 'Days before automatic restarts transition to engaged restart.', minimum: 0, maximum: 30 },
  { name: 'deadlineForFeatureUpdatesInDays', type: 'Int32', description: 'Days before feature updates install automatically.', minimum: 0, maximum: 30 },
  { name: 'deadlineForQualityUpdatesInDays', type: 'Int32', description: 'Days before quality updates install automatically.', minimum: 0, maximum: 30 },
  { name: 'deadlineGracePeriodInDays', type: 'Int32', description: 'Days after the deadline before restarts happen automatically.', minimum: 0, maximum: 7 },
  { name: 'postponeRebootUntilAfterDeadline', type: 'Boolean', description: 'Delays restart outside active hours until the update deadline.' },
  { name: 'autoRestartNotificationDismissal', type: 'autoRestartNotificationDismissalMethod', description: 'Controls how the required-restart notification is dismissed.', options: ['notConfigured', 'automatic', 'user', 'unknownFutureValue'] },
  { name: 'scheduleRestartWarningInHours', type: 'Int32', description: 'Hours before restart to show warning reminders.', options: ['2', '4', '8', '12', '24'] },
  { name: 'scheduleImminentRestartWarningInMinutes', type: 'Int32', description: 'Minutes before restart to show the imminent warning.', options: ['15', '30', '60'] },
  { name: 'userPauseAccess', type: 'enablement', description: 'Controls whether users can pause software updates.', options: ['notConfigured', 'enabled', 'disabled'] },
  { name: 'userWindowsUpdateScanAccess', type: 'enablement', description: 'Controls whether users can scan Windows Update.', options: ['notConfigured', 'enabled', 'disabled'] },
  { name: 'updateNotificationLevel', type: 'windowsUpdateNotificationDisplayOption', description: 'Controls which Windows Update notifications users see.', options: ['notConfigured', 'defaultNotifications', 'restartWarningsOnly', 'disableAllNotifications', 'unknownFutureValue'] },
  { name: 'allowWindows11Upgrade', type: 'Boolean', description: 'Allows eligible Windows 10 devices to upgrade to Windows 11.' },
];

export const WINDOWS_UPDATE_TEMPLATES: WindowsUpdateTemplate[] = [
  {
    resourceType: '#microsoft.graph.windowsUpdateForBusinessConfiguration',
    name: 'Windows Update for Business configuration',
    family: 'WUfB',
    description: 'Intune device configuration for Windows Update deferrals, deadlines, restart behavior, pause controls, and update source.',
    docsUrl: `${graphDocs}intune-deviceconfig-windowsupdateforbusinessconfiguration?view=graph-rest-beta`,
    fields: wufbFields,
  },
  {
    resourceType: '#microsoft.graph.windowsFeatureUpdateProfile',
    name: 'Feature update profile',
    family: 'WUfB',
    description: 'Pins a Windows feature update version and controls rollout timing.',
    docsUrl: `${graphDocs}intune-softwareupdate-windowsfeatureupdateprofile?view=graph-rest-beta`,
    fields: [
      { name: 'featureUpdateVersion', type: 'String', description: 'Feature update version offered to targeted devices.' },
      { name: 'rolloutSettings', type: 'windowsUpdateRolloutSettings', description: 'Gradual rollout start/end dates and interval.' },
      { name: 'installLatestWindows10OnWindows11IneligibleDevice', type: 'Boolean', description: 'Installs the latest Windows 10 update on devices that are ineligible for Windows 11.' },
      { name: 'installFeatureUpdatesOptional', type: 'Boolean', description: 'Makes the Windows 11 feature update optional.' },
    ],
  },
  {
    resourceType: '#microsoft.graph.windowsQualityUpdateProfile',
    name: 'Expedited quality update profile',
    family: 'WUfB',
    description: 'Expedites a selected quality update and configures the forced-restart experience.',
    docsUrl: `${graphDocs}intune-softwareupdate-windowsqualityupdateprofile?view=graph-rest-beta`,
    fields: [
      { name: 'expeditedUpdateSettings', type: 'expeditedWindowsQualityUpdateSettings', description: 'Quality update release and days until forced reboot.' },
    ],
  },
  {
    resourceType: '#microsoft.graph.windowsDriverUpdateProfile',
    name: 'Driver update profile',
    family: 'WUfB',
    description: 'Controls manual or automatic approval and deployment deferral for Windows driver updates.',
    docsUrl: `${graphDocs}intune-softwareupdate-windowsdriverupdateprofile?view=graph-rest-beta`,
    fields: [
      { name: 'approvalType', type: 'driverUpdateProfileApprovalType', description: 'Driver update approval mode.', options: ['manual', 'automatic'] },
      { name: 'deploymentDeferralInDays', type: 'Int32', description: 'Days to defer automatically approved driver updates.' },
      { name: 'deviceReporting', type: 'Int32', description: 'Number of devices reporting for the profile.', readOnly: true },
      { name: 'newUpdates', type: 'Int32', description: 'Number of available driver updates.', readOnly: true },
      { name: 'inventorySyncStatus', type: 'windowsDriverUpdateProfileInventorySyncStatus', description: 'Driver inventory synchronization status.', readOnly: true },
    ],
  },
  {
    resourceType: '#microsoft.graph.windowsQualityUpdatePolicy',
    name: 'Quality update policy (Hotpatch)',
    family: 'Hotpatch',
    description: 'Intune quality update policy with Hotpatch enablement and update approval settings.',
    docsUrl: `${graphDocs}intune-softwareupdate-windowsqualityupdatepolicy?view=graph-rest-beta`,
    fields: [
      { name: 'hotpatchEnabled', type: 'Boolean', description: 'Enables quality updates that can be applied without restarting the device.' },
      {
        name: 'approvalSettings',
        type: 'windowsQualityUpdateApprovalSetting[]',
        description: 'Approval rules grouped by update cadence and category. Microsoft documents a maximum of six entries; its Intune UI expects four.',
        maxItems: 6,
        expectedItems: 4,
        itemOdataType: 'microsoft.graph.windowsQualityUpdateApprovalSetting',
        docsUrl: `${graphDocs}intune-softwareupdate-windowsqualityupdateapprovalsetting?view=graph-rest-beta`,
        children: [
          {
            name: 'windowsQualityUpdateCadence',
            label: 'Update cadence',
            type: 'windowsQualityUpdateCadence',
            description: 'Publishing cadence of a quality update catalog item.',
            options: ['monthly', 'outOfBand', 'unknownFutureValue'],
          },
          {
            name: 'windowsQualityUpdateCategory',
            label: 'Update category',
            type: 'windowsQualityUpdateCategory',
            description: 'Category of a Windows quality update catalog item.',
            options: ['all', 'security', 'nonSecurity', 'unknownFutureValue', 'quickMachineRecovery'],
          },
          {
            name: 'approvalMethodType',
            label: 'Approval method',
            type: 'windowsQualityUpdatePolicyApprovalMethodType',
            description: 'Approval method for this group of quality updates.',
            options: ['manual', 'automatic', 'unknownFutureValue'],
          },
          {
            name: 'deferredDeploymentInDay',
            label: 'Deployment deferral (days)',
            type: 'Int32',
            description: 'Deferral days for automatic approval; not applicable to manual approval.',
          },
        ],
      },
    ],
  },
  {
    resourceType: '#microsoft.graph.windowsUpdates.featureUpdatePolicy',
    name: 'Autopatch feature update policy',
    family: 'Autopatch',
    description: 'Graph beta policy for feature update content approval and deployment rings. The target audience is supplied when creating the policy.',
    docsUrl: `${graphDocs}windowsupdates-featureupdatepolicy?view=graph-rest-beta`,
    fields: [
      { name: 'approvalRules', type: 'approvalRule[]', description: 'Rules that determine which matching feature update content is approved.' },
      { name: 'audience', type: 'deploymentAudience', description: 'Tenant-specific Microsoft Entra group audience; provide during deployment.', deploymentOnly: true },
    ],
  },
  {
    resourceType: '#microsoft.graph.windowsUpdates.qualityUpdatePolicy',
    name: 'Autopatch quality update policy',
    family: 'Autopatch',
    description: 'Graph beta policy for quality update content approval and deployment rings. The target audience is supplied when creating the policy.',
    docsUrl: `${graphDocs}windowsupdates-qualityupdatepolicy?view=graph-rest-beta`,
    fields: [
      { name: 'approvalRules', type: 'approvalRule[]', description: 'Rules that determine which matching quality update content is approved.' },
      { name: 'audience', type: 'deploymentAudience', description: 'Tenant-specific Microsoft Entra group audience; provide during deployment.', deploymentOnly: true },
    ],
  },
  {
    resourceType: '#microsoft.graph.windowsUpdates.driverUpdatePolicy',
    name: 'Autopatch driver update policy',
    family: 'Autopatch',
    description: 'Graph beta policy for driver and firmware update approvals and deployment rings.',
    docsUrl: `${graphDocs}windowsupdates-driverupdatepolicy?view=graph-rest-beta`,
    fields: [
      { name: 'approvalRules', type: 'approvalRule[]', description: 'Rules that determine which matching driver and firmware content is approved.' },
      { name: 'audience', type: 'deploymentAudience', description: 'Tenant-specific Microsoft Entra group audience; provide during deployment.', deploymentOnly: true },
    ],
  },
  {
    resourceType: '#microsoft.graph.windowsUpdates.featureUpdateRing',
    name: 'Autopatch feature update ring',
    family: 'Autopatch',
    description: 'Graph beta rollout ring for feature updates, including deferral and gradual offer timing.',
    docsUrl: `${graphDocs}windowsupdates-featureupdatering?view=graph-rest-beta`,
    fields: [
      { name: 'deferralInDays', type: 'Int32', description: 'Feature update deferral period.', minimum: 0, maximum: 30 },
      { name: 'isOfferOptional', type: 'Boolean', description: 'Offers the feature update as optional rather than required.' },
      { name: 'isPaused', type: 'Boolean', description: 'Pauses update offers for this ring.' },
      { name: 'offerDurationInDays', type: 'Int32', description: 'Length of the gradual rollout window.', minimum: 1 },
      { name: 'offerIntervalInDays', type: 'Int32', description: 'Interval between rollout subsets; zero offers to all devices at once.', minimum: 0, maximum: 30 },
      { name: 'includedGroupAssignment', type: 'includedGroupAssignment', description: 'Tenant-specific included device groups; provide during deployment.', deploymentOnly: true },
      { name: 'excludedGroupAssignment', type: 'excludedGroupAssignment', description: 'Tenant-specific excluded device groups; provide during deployment.', deploymentOnly: true },
    ],
  },
  {
    resourceType: '#microsoft.graph.windowsUpdates.qualityUpdateRing',
    name: 'Autopatch quality update ring (Hotpatch)',
    family: 'Autopatch',
    alsoIn: ['Hotpatch'],
    description: 'Graph beta rollout ring for quality updates, including Hotpatch and tenant-specific group targeting.',
    docsUrl: `${graphDocs}windowsupdates-qualityupdatering?view=graph-rest-beta`,
    fields: [
      { name: 'deferralInDays', type: 'Int32', description: 'Quality update deferral period.', minimum: 0, maximum: 30 },
      { name: 'isHotpatchEnabled', type: 'Boolean', description: 'Enables available Hotpatch updates for the ring.' },
      { name: 'isPaused', type: 'Boolean', description: 'Pauses update offers for this ring.' },
      { name: 'includedGroupAssignment', type: 'includedGroupAssignment', description: 'Tenant-specific included device groups; provide during deployment.', deploymentOnly: true },
      { name: 'excludedGroupAssignment', type: 'excludedGroupAssignment', description: 'Tenant-specific excluded device groups; provide during deployment.', deploymentOnly: true },
    ],
  },
  {
    resourceType: '#microsoft.graph.windowsUpdates.driverUpdateRing',
    name: 'Autopatch driver update ring',
    family: 'Autopatch',
    description: 'Graph beta rollout ring for driver and firmware updates.',
    docsUrl: `${graphDocs}windowsupdates-driverupdatering?view=graph-rest-beta`,
    fields: [
      { name: 'deferralInDays', type: 'Int32', description: 'Days to defer update offers.', minimum: 0, maximum: 30 },
      { name: 'isPaused', type: 'Boolean', description: 'Pauses update offers for this ring.' },
      { name: 'includedGroupAssignment', type: 'includedGroupAssignment', description: 'Tenant-specific included device groups; provide during deployment.', deploymentOnly: true },
      { name: 'excludedGroupAssignment', type: 'excludedGroupAssignment', description: 'Tenant-specific excluded device groups; provide during deployment.', deploymentOnly: true },
    ],
  },
];

export function getWindowsUpdateTemplate(resourceType: string): WindowsUpdateTemplate | undefined {
  return WINDOWS_UPDATE_TEMPLATES.find((template) => template.resourceType === resourceType);
}

export function createWufbPolicyGraph(displayName: string, description: string, settings: Record<string, unknown> = {}): Record<string, unknown> {
  const template = getWindowsUpdateTemplate(WUFB_POLICY_TYPE);
  if (!template) throw new Error('The Windows Update for Business schema is unavailable.');
  if (!displayName.trim() || displayName.length > 120 || description.length > 1000) {
    throw new Error('Enter a policy name of 1-120 characters and a description no longer than 1,000 characters.');
  }
  const fields = new Map(template.fields.filter((field) => !field.readOnly).map((field) => [field.name, field]));
  const graphPolicy: Record<string, unknown> = {
    '@odata.type': WUFB_POLICY_TYPE,
    displayName,
    description,
  };
  for (const [name, rawValue] of Object.entries(settings)) {
    const field = fields.get(name);
    if (!field) throw new Error(`"${name}" is not a configurable Windows Update for Business setting.`);
    if (rawValue === null || rawValue === undefined) continue;
    if (name === 'installationSchedule') {
      if (!rawValue || typeof rawValue !== 'object' || Array.isArray(rawValue)) {
        throw new Error('Installation schedule must include a day and time.');
      }
      const schedule = rawValue as Record<string, unknown>;
      const day = schedule.scheduledInstallDay;
      const time = schedule.scheduledInstallTime;
      const dayOptions = field.children?.find((child) => child.name === 'scheduledInstallDay')?.options ?? [];
      if (!field.itemOdataType || typeof day !== 'string' || !dayOptions.includes(day) || typeof time !== 'string' || !/^(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d+)?$/.test(time)) {
        throw new Error('Installation schedule must use a supported day and a valid time.');
      }
      graphPolicy[name] = { '@odata.type': field.itemOdataType, scheduledInstallDay: day, scheduledInstallTime: time };
      continue;
    }
    if (field.type === 'Boolean') {
      if (typeof rawValue !== 'boolean') throw new Error(`${field.name} must be true or false.`);
      graphPolicy[name] = rawValue;
      continue;
    }
    if (field.type === 'Int32') {
      const value = typeof rawValue === 'number' ? rawValue : typeof rawValue === 'string' && /^\d+$/.test(rawValue) ? Number(rawValue) : NaN;
      if (!Number.isInteger(value) || (field.minimum !== undefined && value < field.minimum) || (field.maximum !== undefined && value > field.maximum) ||
          (field.options?.length && !field.options.includes(String(value)))) {
        throw new Error(`${field.name} must be a supported integer${field.minimum !== undefined || field.maximum !== undefined ? ` between ${field.minimum ?? 'any'} and ${field.maximum ?? 'any'}` : ''}.`);
      }
      graphPolicy[name] = value;
      continue;
    }
    if (typeof rawValue !== 'string' || !field.options?.includes(rawValue)) {
      throw new Error(`${field.name} must be one of its listed values.`);
    }
    graphPolicy[name] = rawValue;
  }
  return sanitizeWindowsUpdatePolicy(graphPolicy).graphPolicy;
}

export function createWindowsUpdatePolicyTemplate(resourceType: WindowsUpdatePolicyType): Record<string, unknown> {
  const template = getWindowsUpdateTemplate(resourceType);
  if (!template) throw new Error(`Unknown Windows update policy type "${resourceType}".`);
  const graphPolicy: Record<string, unknown> = {
    '@odata.type': resourceType,
    displayName: `New ${template.name}`,
    description: '',
  };
  if (resourceType.startsWith('#microsoft.graph.windowsUpdates.') && resourceType.endsWith('Policy')) {
    graphPolicy.approvalRules = [];
  }
  if (resourceType === '#microsoft.graph.windowsUpdates.featureUpdateRing') {
    Object.assign(graphPolicy, { isPaused: false, isOfferOptional: false, offerDurationInDays: 1, offerIntervalInDays: 0 });
  }
  if (resourceType === '#microsoft.graph.windowsUpdates.qualityUpdateRing' ||
      resourceType === '#microsoft.graph.windowsUpdates.driverUpdateRing') {
    graphPolicy.isPaused = false;
  }
  return graphPolicy;
}

export function matchingWindowsUpdateTemplates(query: string, family?: WindowsUpdateFamily): WindowsUpdateTemplate[] {
  const terms = query.toLowerCase().split(/[,\s]+/).filter(Boolean);
  return WINDOWS_UPDATE_TEMPLATES.flatMap((template) => {
    if (family && template.family !== family && !template.alsoIn?.includes(family)) return [];
    const fields = template.fields.filter((field) => {
      const haystack = [field.name, field.type, field.description, ...(field.options ?? [])].join(' ').toLowerCase();
      return terms.every((term) => haystack.includes(term));
    });
    const templateMatches = terms.every((term) =>
      `${template.name} ${template.family} ${template.alsoIn?.join(' ') ?? ''} ${template.description} ${template.resourceType}`.toLowerCase().includes(term));
    return templateMatches ? [template] : fields.length ? [{ ...template, fields }] : [];
  });
}
