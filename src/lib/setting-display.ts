import type { SettingDefinition } from './types';

// Pages Router serializes this into both HTML and route JSON. Omit missing
// properties rather than passing undefined through getStaticProps.
export function displayDefinition(s: SettingDefinition): SettingDefinition {
  const result: SettingDefinition = {
    '@odata.type': s['@odata.type'], id: s.id, name: s.name, displayName: s.displayName, categoryId: s.categoryId,
  };
  if (s.description) result.description = s.description;
  if (s.baseUri) result.baseUri = s.baseUri;
  if (s.offsetUri) result.offsetUri = s.offsetUri;
  if (s.infoUrls?.length) result.infoUrls = s.infoUrls;
  if (s.applicability) {
    const { platform, technologies, windowsSkus } = s.applicability;
    result.applicability = {
      ...(platform && { platform }), ...(technologies && { technologies }),
      ...(windowsSkus?.length && { windowsSkus }),
    };
  }
  if (s.defaultOptionId != null) result.defaultOptionId = s.defaultOptionId;
  if (s.options?.length) {
    result.options = s.options.map(({ itemId, displayName, description, dependedOnBy }) => ({
      itemId, displayName,
      ...(description && { description }),
      ...(dependedOnBy?.length && { dependedOnBy }),
    }));
  }
  return result;
}
