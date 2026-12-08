import { z } from 'zod';

export type SettingInstance =
  | SimpleSettingInstance
  | SimpleSettingCollectionInstance
  | ChoiceSettingInstance
  | ChoiceSettingCollectionInstance
  | GroupSettingInstance
  | GroupSettingCollectionInstance;

export const SettingInstanceSchema: z.ZodType<SettingInstance> = z.lazy(() =>
  z.discriminatedUnion('@odata.type', [
    SimpleSettingInstanceSchema,
    SimpleSettingCollectionInstanceSchema,
    ChoiceSettingInstanceSchema,
    ChoiceSettingCollectionInstanceSchema,
    GroupSettingInstanceSchema,
    GroupSettingCollectionInstanceSchema,
  ])
);

const SettingDefinitionIdSchema = z.string().nonempty();

// Template ids tie a setting to an Endpoint Security template; kept so an exported policy round-trips.
type InstanceTemplate = { settingInstanceTemplateReference?: { settingInstanceTemplateId: string } | null };
type ValueTemplate = { settingValueTemplateReference?: { settingValueTemplateId: string; useTemplateDefault?: boolean } | null };
const instanceTemplate = { settingInstanceTemplateReference: z.object({ settingInstanceTemplateId: z.string() }).nullish() };
const valueTemplate = { settingValueTemplateReference: z.object({ settingValueTemplateId: z.string(), useTemplateDefault: z.boolean().optional() }).nullish() };

type ChoiceSettingValue = ValueTemplate & {
  '@odata.type'?: '#microsoft.graph.deviceManagementConfigurationChoiceSettingValue';
  value: string;
  children: SettingInstance[];
};

const ChoiceSettingValueSchema = z.object({
  '@odata.type': z.literal(
    '#microsoft.graph.deviceManagementConfigurationChoiceSettingValue'
  ).optional(),
  value: z.string(),
  children: z.array(SettingInstanceSchema),
  ...valueTemplate,
});

type GroupSettingValue = ValueTemplate & {
  '@odata.type'?: '#microsoft.graph.deviceManagementConfigurationGroupSettingValue';
  children: SettingInstance[];
};

const GroupSettingValueSchema = z.object({
  '@odata.type': z.literal(
    '#microsoft.graph.deviceManagementConfigurationGroupSettingValue'
  ).optional(),
  children: z.array(SettingInstanceSchema),
  ...valueTemplate,
});

type SimpleSettingValue = ValueTemplate & {
  '@odata.type':
    | '#microsoft.graph.deviceManagementConfigurationIntegerSettingValue'
    | '#microsoft.graph.deviceManagementConfigurationReferenceSettingValue'
    | '#microsoft.graph.deviceManagementConfigurationSecretSettingValue'
    | '#microsoft.graph.deviceManagementConfigurationStringSettingValue';
  value: string | number;
};

const SimpleSettingValueSchema = z.discriminatedUnion('@odata.type', [
  z.object({
    '@odata.type': z.literal(
      '#microsoft.graph.deviceManagementConfigurationIntegerSettingValue'
    ),
    value: z.int(),
    ...valueTemplate,
  }),
  z.object({
    '@odata.type': z.literal(
      '#microsoft.graph.deviceManagementConfigurationReferenceSettingValue'
    ),
    value: z.string(),
    ...valueTemplate,
  }),
  z.object({
    '@odata.type': z.literal(
      '#microsoft.graph.deviceManagementConfigurationSecretSettingValue'
    ),
    value: z.string(),
    valueState: z.enum(['invalid', 'notEncrypted', 'encryptedValueToken']),
    ...valueTemplate,
  }),
  z.object({
    '@odata.type': z.literal(
      '#microsoft.graph.deviceManagementConfigurationStringSettingValue'
    ),
    value: z.string(),
    ...valueTemplate,
  }),
]);

type SimpleSettingInstance = InstanceTemplate & {
  '@odata.type': '#microsoft.graph.deviceManagementConfigurationSimpleSettingInstance';
  settingDefinitionId: string;
  simpleSettingValue: SimpleSettingValue;
};

const SimpleSettingInstanceSchema = z.object({
  '@odata.type': z.literal(
    '#microsoft.graph.deviceManagementConfigurationSimpleSettingInstance'
  ),
  settingDefinitionId: SettingDefinitionIdSchema,
  ...instanceTemplate,
  simpleSettingValue: SimpleSettingValueSchema,
});

type SimpleSettingCollectionInstance = InstanceTemplate & {
  '@odata.type': '#microsoft.graph.deviceManagementConfigurationSimpleSettingCollectionInstance';
  settingDefinitionId: string;
  simpleSettingCollectionValue: SimpleSettingValue[];
};

const SimpleSettingCollectionInstanceSchema = z.object({
  '@odata.type': z.literal(
    '#microsoft.graph.deviceManagementConfigurationSimpleSettingCollectionInstance'
  ),
  settingDefinitionId: SettingDefinitionIdSchema,
  ...instanceTemplate,
  simpleSettingCollectionValue: z.array(SimpleSettingValueSchema),
});

type ChoiceSettingInstance = InstanceTemplate & {
  '@odata.type': '#microsoft.graph.deviceManagementConfigurationChoiceSettingInstance';
  settingDefinitionId: string;
  choiceSettingValue: ChoiceSettingValue;
};

const ChoiceSettingInstanceSchema = z.object({
  '@odata.type': z.literal(
    '#microsoft.graph.deviceManagementConfigurationChoiceSettingInstance'
  ),
  settingDefinitionId: SettingDefinitionIdSchema,
  ...instanceTemplate,
  choiceSettingValue: ChoiceSettingValueSchema,
});

type ChoiceSettingCollectionInstance = InstanceTemplate & {
  '@odata.type': '#microsoft.graph.deviceManagementConfigurationChoiceSettingCollectionInstance';
  settingDefinitionId: string;
  choiceSettingCollectionValue: ChoiceSettingValue[];
};

const ChoiceSettingCollectionInstanceSchema = z.object({
  '@odata.type': z.literal(
    '#microsoft.graph.deviceManagementConfigurationChoiceSettingCollectionInstance'
  ),
  settingDefinitionId: SettingDefinitionIdSchema,
  ...instanceTemplate,
  choiceSettingCollectionValue: z.array(ChoiceSettingValueSchema),
});

type GroupSettingInstance = InstanceTemplate & {
  '@odata.type': '#microsoft.graph.deviceManagementConfigurationGroupSettingInstance';
  settingDefinitionId: string;
  groupSettingValue: GroupSettingValue;
};

const GroupSettingInstanceSchema = z.object({
  '@odata.type': z.literal(
    '#microsoft.graph.deviceManagementConfigurationGroupSettingInstance'
  ),
  settingDefinitionId: SettingDefinitionIdSchema,
  ...instanceTemplate,
  groupSettingValue: GroupSettingValueSchema,
});

type GroupSettingCollectionInstance = InstanceTemplate & {
  '@odata.type': '#microsoft.graph.deviceManagementConfigurationGroupSettingCollectionInstance';
  settingDefinitionId: string;
  groupSettingCollectionValue: GroupSettingValue[];
};

const GroupSettingCollectionInstanceSchema = z.object({
  '@odata.type': z.literal(
    '#microsoft.graph.deviceManagementConfigurationGroupSettingCollectionInstance'
  ),
  settingDefinitionId: SettingDefinitionIdSchema,
  ...instanceTemplate,
  groupSettingCollectionValue: z.array(GroupSettingValueSchema),
});

export const ConfigurationPolicySchema = z.object({
  '@odata.context': z.literal(
    'https://graph.microsoft.com/beta/$metadata#deviceManagement/configurationPolicies/$entity'
  ),
  id: z.guid(),
  name: z.string().nonempty(),
  lastModifiedDateTime: z.iso.datetime(),
  templateReference: z.object({
    templateId: z.string(),
    templateFamily: z.string(),
    templateDisplayName: z.string().nullable(),
    templateDisplayVersion: z.string().nullable(),
  }).optional(),
  settings: z.array(z.object({
    settingInstance: SettingInstanceSchema,
  })),
});

export type ConfigurationPolicy = z.infer<typeof ConfigurationPolicySchema>;
