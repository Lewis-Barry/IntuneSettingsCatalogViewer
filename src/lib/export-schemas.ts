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

type ChoiceSettingValue = {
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
});

type GroupSettingValue = {
  '@odata.type'?: '#microsoft.graph.deviceManagementConfigurationGroupSettingValue';
  children: SettingInstance[];
};

const GroupSettingValueSchema = z.object({
  '@odata.type': z.literal(
    '#microsoft.graph.deviceManagementConfigurationGroupSettingValue'
  ).optional(),
  children: z.array(SettingInstanceSchema),
});

type SimpleSettingValue = {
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
  }),
  z.object({
    '@odata.type': z.literal(
      '#microsoft.graph.deviceManagementConfigurationReferenceSettingValue'
    ),
    value: z.string(),
  }),
  z.object({
    '@odata.type': z.literal(
      '#microsoft.graph.deviceManagementConfigurationSecretSettingValue'
    ),
    value: z.string(),
    valueState: z.enum(['invalid', 'notEncrypted', 'encryptedValueToken']),
  }),
  z.object({
    '@odata.type': z.literal(
      '#microsoft.graph.deviceManagementConfigurationStringSettingValue'
    ),
    value: z.string(),
  }),
]);

type SimpleSettingInstance = {
  '@odata.type': '#microsoft.graph.deviceManagementConfigurationSimpleSettingInstance';
  settingDefinitionId: string;
  simpleSettingValue: SimpleSettingValue;
};

const SimpleSettingInstanceSchema = z.object({
  '@odata.type': z.literal(
    '#microsoft.graph.deviceManagementConfigurationSimpleSettingInstance'
  ),
  settingDefinitionId: SettingDefinitionIdSchema,
  simpleSettingValue: SimpleSettingValueSchema,
});

type SimpleSettingCollectionInstance = {
  '@odata.type': '#microsoft.graph.deviceManagementConfigurationSimpleSettingCollectionInstance';
  settingDefinitionId: string;
  simpleSettingCollectionValue: SimpleSettingValue[];
};

const SimpleSettingCollectionInstanceSchema = z.object({
  '@odata.type': z.literal(
    '#microsoft.graph.deviceManagementConfigurationSimpleSettingCollectionInstance'
  ),
  settingDefinitionId: SettingDefinitionIdSchema,
  simpleSettingCollectionValue: z.array(SimpleSettingValueSchema),
});

type ChoiceSettingInstance = {
  '@odata.type': '#microsoft.graph.deviceManagementConfigurationChoiceSettingInstance';
  settingDefinitionId: string;
  choiceSettingValue: ChoiceSettingValue;
};

const ChoiceSettingInstanceSchema = z.object({
  '@odata.type': z.literal(
    '#microsoft.graph.deviceManagementConfigurationChoiceSettingInstance'
  ),
  settingDefinitionId: SettingDefinitionIdSchema,
  choiceSettingValue: ChoiceSettingValueSchema,
});

type ChoiceSettingCollectionInstance = {
  '@odata.type': '#microsoft.graph.deviceManagementConfigurationChoiceSettingCollectionInstance';
  settingDefinitionId: string;
  choiceSettingCollectionValue: ChoiceSettingValue[];
};

const ChoiceSettingCollectionInstanceSchema = z.object({
  '@odata.type': z.literal(
    '#microsoft.graph.deviceManagementConfigurationChoiceSettingCollectionInstance'
  ),
  settingDefinitionId: SettingDefinitionIdSchema,
  choiceSettingCollectionValue: z.array(ChoiceSettingValueSchema),
});

type GroupSettingInstance = {
  '@odata.type': '#microsoft.graph.deviceManagementConfigurationGroupSettingInstance';
  settingDefinitionId: string;
  groupSettingValue: GroupSettingValue;
};

const GroupSettingInstanceSchema = z.object({
  '@odata.type': z.literal(
    '#microsoft.graph.deviceManagementConfigurationGroupSettingInstance'
  ),
  settingDefinitionId: SettingDefinitionIdSchema,
  groupSettingValue: GroupSettingValueSchema,
});

type GroupSettingCollectionInstance = {
  '@odata.type': '#microsoft.graph.deviceManagementConfigurationGroupSettingCollectionInstance';
  settingDefinitionId: string;
  groupSettingCollectionValue: GroupSettingValue[];
};

const GroupSettingCollectionInstanceSchema = z.object({
  '@odata.type': z.literal(
    '#microsoft.graph.deviceManagementConfigurationGroupSettingCollectionInstance'
  ),
  settingDefinitionId: SettingDefinitionIdSchema,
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
