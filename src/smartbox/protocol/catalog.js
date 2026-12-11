// Catalogue lookups. The effect and parameter catalogue is vendor data: it is regenerated locally by the research
// repository's catalogue tool and given to this library at run time. Nothing of it is in this folder; tests
// use an invented catalogue of the same shape (testkit/fixtures.js).
//
// Shape (only the fields this library reads):
//   { modules: [ { id, name, effects: [ { id, name, params: [ { id, name, kind, min, max, default, sync } ] } ] } ] }
// `sync` of a Time or Rate parameter is the parameter number of its Sync switch in the same effect, or null.

/**
 * @typedef {object} CatalogParam
 * @property {number} id the parameter number on the wire
 * @property {string} name
 * @property {string} [kind] 'range', 'toggle' or 'enum'
 * @property {number} min
 * @property {number} max
 * @property {number} default
 * @property {number | null} [sync]
 *
 * @typedef {object} CatalogEffect
 * @property {number} id the effect number on the wire
 * @property {string} name
 * @property {CatalogParam[]} params
 *
 * @typedef {object} Catalog
 * @property {{ id: number, name: string, effects: CatalogEffect[] }[]} modules
 */

/**
 * Checks a catalogue's shape and indexes it.
 * @param {Catalog} catalog
 */
export function indexCatalog(catalog) {
  if (!catalog || !Array.isArray(catalog.modules)) throw new TypeError('catalogue has no "modules" list');
  /** @type {Map<number, Map<number, CatalogEffect>>} */
  const byModule = new Map();
  for (const module of catalog.modules) {
    if (!Number.isInteger(module.id) || !Array.isArray(module.effects)) throw new TypeError('catalogue module without id or effects');
    if (byModule.has(module.id)) throw new TypeError(`catalogue lists module ${module.id} twice`);
    const effects = new Map();
    for (const effect of module.effects) {
      if (!Number.isInteger(effect.id) || !Array.isArray(effect.params)) throw new TypeError(`catalogue module ${module.id}: effect without id or params`);
      if (effects.has(effect.id)) throw new TypeError(`catalogue module ${module.id} lists effect ${effect.id} twice`);
      const ids = new Set();
      for (const p of effect.params) {
        if (!Number.isInteger(p.id) || typeof p.min !== 'number' || typeof p.max !== 'number' || typeof p.default !== 'number' || p.min > p.max) {
          throw new TypeError(`catalogue module ${module.id}, effect ${effect.id}: parameter without id, range or default`);
        }
        if (ids.has(p.id)) throw new TypeError(`catalogue module ${module.id}, effect ${effect.id} lists parameter ${p.id} twice`);
        ids.add(p.id);
      }
      for (const p of effect.params) {
        if (p.sync != null && !ids.has(p.sync)) throw new TypeError(`catalogue module ${module.id}, effect ${effect.id}: parameter ${p.id} names a Sync switch ${p.sync} that the effect does not have`);
      }
      effects.set(effect.id, effect);
    }
    byModule.set(module.id, effects);
  }
  return {
    catalog,
    /** @param {number} module @param {number} effect @returns {CatalogEffect | undefined} */
    effect: (module, effect) => byModule.get(module)?.get(effect),
    /** @param {number} module @returns {CatalogEffect[]} */
    effects: (module) => Array.from(byModule.get(module)?.values() ?? []),
    /** @param {number} module @param {number} effect @param {number} parameter @returns {CatalogParam | undefined} */
    param: (module, effect, parameter) => byModule.get(module)?.get(effect)?.params.find((p) => p.id === parameter),
    /**
     * The parameters a Sync switch governs: those of the effect whose `sync` is this parameter number.
     * @param {number} module @param {number} effect @param {number} parameter
     * @returns {CatalogParam[]}
     */
    governedBy: (module, effect, parameter) => (byModule.get(module)?.get(effect)?.params ?? []).filter((p) => p.sync === parameter),
  };
}

/** @typedef {ReturnType<typeof indexCatalog>} CatalogIndex */
