import { type GameCatalog, getCatalog, resolveEntityName } from '@rbd/catalog';

export type CatalogSection = Exclude<keyof GameCatalog, 'version' | 'versions' | 'updatedAt'>;

/** The localized name of an entity, or its slug when the catalog does not know it. */
export function entityName(slug: string, locale: string, ...sections: CatalogSection[]): string {
  const catalog = getCatalog();
  for (const section of sections) {
    const entities = catalog[section];
    if (Object.hasOwn(entities, slug)) return resolveEntityName(entities[slug]!, locale);
  }
  return slug;
}
