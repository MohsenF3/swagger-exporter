import { object, type Contract, type ObjectValue } from './contract.ts';
import { stringList } from './schema.ts';

type Direction = 0 | 1; // request, response
const record = (value: unknown): ObjectValue => object(value) ? value : {};
const entries = (value: unknown) => Object.entries(record(value));
const list = (value: unknown): unknown[] => Array.isArray(value) ? value : [];
const pascal = (value: string) => value.slice(0, 160).replace(/[A-Za-z0-9]+/g, word => word[0].toUpperCase() + word.slice(1)).replace(/[^A-Za-z0-9]/g, '');
const clean = (text: string) => text.replace(/\*\//g, '* /').replace(/[\x00-\x1f\x7f\u0085\u2028\u2029\u202a-\u202e\u2066-\u2069]/g, ' ');
const comment = (text: string) => `/* ${clean(text)} */`;
const quote = (text: string) => JSON.stringify(text).replace(/[\u0085\u2028\u2029\u202a-\u202e\u2066-\u2069]/g, c => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`);
const key = (name: string) => /^[A-Za-z_$][\w$]*$/.test(name) ? name : quote(name);
const unknown = (reason: string) => `${comment(reason)} unknown`;
function join(types: string[], operator: ' | ' | ' & '): string {
  const unique = [...new Set(types)];
  return unique.length > 1 ? `(${unique.join(operator)})` : unique[0] ?? 'never';
}
const shape = (fields: string[]) => fields.length ? `{\n${fields.map(field => field.replace(/^/gm, '  ')).join('\n')}\n}` : '{ [key: string]: never }';
const ignored = new Set(['title', 'description', 'example', 'examples', 'default', 'deprecated', 'readOnly', 'writeOnly', '$comment', '$defs', 'definitions', 'externalDocs', 'xml']);
const rules = new Set(['format', 'pattern', 'minLength', 'maxLength', 'minimum', 'maximum', 'exclusiveMinimum', 'exclusiveMaximum', 'multipleOf', 'minItems', 'maxItems', 'uniqueItems', 'minProperties', 'maxProperties']);
const handled = new Set(['type', 'enum', 'const', 'nullable', 'x-nullable', 'properties', 'required', 'additionalProperties', 'items', 'prefixItems', 'allOf', 'anyOf', 'oneOf']);
const literal = (value: unknown) => typeof value === 'string' ? quote(value) : value === null || typeof value === 'boolean' || (typeof value === 'number' && Number.isFinite(value)) ? String(value) : undefined;
const mime = (name: string) => name === 'application/json' ? 'Json' : name === 'text/plain' ? 'Text' : pascal(name) || 'Media';
const marker = /\x00(\d+)([go])\x00/g; // NUL cannot appear in emitted names, strings or comments.
const arrayOf = (type: string) => /^\s*\/\*|\n/.test(type) ? `(${type})[]` : `${type}[]`;
const matchesLiteral = (type: string, value: unknown): boolean => type === 'null' ? value === null
  : type === 'integer' ? typeof value === 'number' && Number.isInteger(value)
    : ['string', 'number', 'boolean'].includes(type) && typeof value === type;

export function exportTypeScript(contract: Contract): string {
  const { data, operation } = contract;
  const op = operation.value;
  const v2 = data.swagger === '2.0';
  const v31 = typeof data.openapi === 'string' && data.openapi.startsWith('3.1.');
  const references = record(data.references);
  const names = new Set<string>();
  const prefix = pascal(operation.method.toLowerCase()) + (pascal(operation.path) || 'Root');
  const output: { text: string; direction: Direction }[] = [];
  const refs: { ref: string; types: [string, string]; split?: boolean; names: [string, string] }[] = [];
  const refIds = new Map<string, number>();
  const budgets = [30_000, 30_000];
  function name(base: string): string {
    let result = /^\d/.test(base) ? `Schema${base}` : base;
    const stem = result;
    for (let n = 2; names.has(result); n++) result = `${stem}_${n}`;
    names.add(result);
    return result;
  }
  function follow(value: unknown): ObjectValue | undefined {
    const seen = new Set<string>();
    while (object(value) && typeof value.$ref === 'string') {
      const ref = value.$ref;
      if (seen.has(ref) || !Object.hasOwn(references, ref)) return;
      seen.add(ref);
      value = references[ref];
    }
    return object(value) ? value : undefined;
  }
  function access(raw: unknown, direction: Direction, depth = 0, seen = new Set<string>()): boolean {
    if (!object(raw) || depth > 24 || --budgets[direction] < 0) return false;
    if (typeof raw.$ref === 'string') {
      if (!seen.has(raw.$ref) && Object.hasOwn(references, raw.$ref) && access(references[raw.$ref], direction, depth + 1, new Set(seen).add(raw.$ref))) return true;
      if (!v31) return false;
    }
    return raw[direction === 0 ? 'readOnly' : 'writeOnly'] === true || list(raw.allOf).some(part => access(part, direction, depth + 1, seen));
  }
  function render(raw: unknown, direction: Direction, depth = 0, guarded = false): string {
    // ponytail: cap inline work; local references get their own budgeted declarations.
    if (--budgets[direction] < 0 || depth > 60) return unknown('Schema export limit reached.');
    if (raw === true) return 'unknown';
    if (raw === false) return 'never';
    if (!object(raw)) return unknown('No usable schema documented.');
    const child = (value: unknown, nested = guarded) => render(value, direction, depth + 1, nested);
    const parts: string[] = [];
    const notes: string[] = [];
    if (typeof raw.$ref === 'string') {
      const ref = raw.$ref;
      if (!Object.hasOwn(references, ref)) parts.push(unknown(`Reference not resolved: ${ref.slice(0, 240)}`));
      else {
        let id = refIds.get(ref);
        if (id === undefined) {
          id = refs.length;
          refIds.set(ref, id);
          refs.push({ ref, types: ['', ''], names: ['', ''] });
        }
        parts.push(`\x00${id}${guarded ? 'g' : 'o'}\x00`);
      }
      if (!v31) return parts[0];
    }
    for (const k of Object.keys(raw)) {
      if (!rules.has(k) && !handled.has(k) && !ignored.has(k) && k !== '$ref' && !k.startsWith('x-')) notes.push(`${k} not enforced`);
    }
    const declared = typeof raw.type === 'string' ? [raw.type] : Array.isArray(raw.type) ? stringList(raw.type) : [];
    const inferred = raw.properties !== undefined || Array.isArray(raw.required) || raw.additionalProperties !== undefined ? 'object' : raw.items !== undefined || raw.prefixItems !== undefined ? 'array' : undefined;
    const types = declared.length ? declared : inferred ? [inferred] : [];
    if (!declared.length && inferred) notes.push(`Assumes ${inferred}; no explicit type`);
    const nullable = !v31 && ((!v2 && raw.nullable === true && declared.length > 0) || (v2 && raw['x-nullable'] === true));
    const enumValues = Array.isArray(raw.enum) ? raw.enum : undefined;
    const scalarEnum = enumValues?.every(value => literal(value) !== undefined) && raw.format !== 'binary';
    if (types.length && !scalarEnum) {
      const base = types.map(type => {
        switch (type) {
          case 'integer': return 'number';
          case 'number': case 'boolean': case 'null': return type;
          case 'string': return raw.format === 'binary' ? unknown('Binary payload; representation depends on the transport.') : 'string';
          case 'file': return unknown('Binary file; representation depends on the transport.');
          case 'array': {
            const prefix = list(raw.prefixItems);
            if (prefix.length) {
              const min = typeof raw.minItems === 'number' ? raw.minItems : 0;
              const tuple = prefix.map((item, i) => i < min ? child(item, true) : `(${child(item, true)})?`);
              if (raw.items !== false) tuple.push(`...${arrayOf(raw.items === undefined ? 'unknown' : child(raw.items, true))}`);
              return `[${tuple.join(', ')}]`;
            }
            return arrayOf(raw.items === undefined ? 'unknown' : child(raw.items, true));
          }
          case 'object': {
            const properties = record(raw.properties);
            const required = new Set(stringList(raw.required));
            const fields: string[] = [];
            for (const prop of new Set([...Object.keys(properties), ...required])) {
              if (budgets[direction] < 0) return unknown('Schema export limit reached.');
              const value = Object.hasOwn(properties, prop) ? properties[prop] : true;
              if (access(value, direction)) continue;
              fields.push(`${key(prop)}${required.has(prop) ? '' : '?'}: ${child(value, true)};`);
            }
            if (entries(raw.patternProperties).length || (raw.additionalProperties === true && fields.length)) {
              fields.push('[key: string]: unknown;');
            } else if (raw.additionalProperties !== false && !fields.length) {
              fields.push(`[key: string]: ${raw.additionalProperties === undefined ? 'unknown' : child(raw.additionalProperties, true)};`);
            } else if (object(raw.additionalProperties)) {
              notes.push('Extra keys have a schema; TypeScript string index widened to unknown to keep named fields');
              fields.push('[key: string]: unknown;');
            }
            return shape(fields);
          }
          default: return unknown(`Unsupported schema type: ${type.slice(0, 160)}`);
        }
      });
      parts.push(join(nullable ? [...base, 'null'] : base, ' | '));
    }
    for (const combinator of ['allOf', 'anyOf', 'oneOf']) {
      if (!Array.isArray(raw[combinator])) continue;
      if (combinator === 'oneOf') notes.push('oneOf approximated by a union; exactly one match is not enforced');
      const variants = list(raw[combinator]);
      parts.push(variants.length > budgets[direction] ? unknown('Schema export limit reached.') : join(variants.map(value => child(value)), combinator === 'allOf' ? ' & ' : ' | '));
    }
    for (const values of [scalarEnum ? enumValues?.filter(value => !types.length || (nullable && value === null) || types.some(type => matchesLiteral(type, value))) : enumValues, Object.hasOwn(raw, 'const') ? [raw.const] : undefined]) {
      if (!values) continue;
      const literals = values.map(literal);
      parts.push(literals.some(value => value === undefined) ? unknown('Non-scalar literal constraints are not represented.') : join(literals as string[], ' | '));
    }
    return `${notes.length ? `${comment(notes.join('; '))} ` : ''}${parts.length ? join(parts, ' & ') : unknown('Schema does not specify a usable type.')}`;
  }

  const note = (message: string) => output.push({ text: `// ${clean(message)}`, direction: 0 });
  function add(suffix: string, type: string, direction: Direction, label?: string): void {
    output.push({ text: `${label ? `// ${clean(label)}\n` : ''}export type ${name(prefix + suffix)} = ${type};`, direction });
  }
  function fieldType(field: ObjectValue, direction: Direction): string {
    if (field.schema !== undefined) return render(field.schema, direction);
    const media = entries(field.content);
    if (media.length) return join(media.map(([label, value]) => `${comment(label)} ${render(record(value).schema, direction)}`), ' | ');
    return render(v2 ? Object.fromEntries(Object.entries(field).filter(([k]) => k !== 'required' && (handled.has(k) || rules.has(k) || k === 'collectionFormat'))) : undefined, direction);
  }
  const field = (label: string, value: ObjectValue, direction: Direction, required = value.required === true) => `${key(label)}${required ? '' : '?'}: ${fieldType(value, direction)};`;
  const bodyMedia = (suffix: string, content: [string, unknown][], direction: Direction, label: string, modelOnly = false) => {
    for (const [media, schema] of content.sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)) {
      const type = render(schema, direction);
      if (modelOnly && /^\x00\d+[go]\x00(?:\[\])?$/.test(type)) {
        output.push({ text: type, direction });
      } else {
        add(suffix + (media ? mime(media) : 'UnspecifiedMedia'), type, direction, `${label} · ${media || 'media type not specified'}`);
      }
    }
  };
  const swaggerMedia = (source: unknown, schema: unknown): [string, unknown][] => {
    const media = stringList(source);
    return (media.length ? [...new Set(media)] : ['']).map(label => [label, schema]);
  };
  const parameters = new Map<string, ObjectValue>();
  for (const raw of [...list(record(data.pathContext).parameters), ...list(op.parameters)]) {
    const param = follow(raw);
    if (!param || typeof param.in !== 'string' || typeof param.name !== 'string') note('A parameter is invalid or has an unresolved reference.');
    else parameters.set(`${param.in}:${param.name}`, param);
  }
  const paramsAt = (location: string) => [...parameters.values()].filter(param => param.in === location);
  for (const [location, suffix] of [['path', 'PathParams'], ['query', 'QueryParams'], ['header', 'RequestHeaders'], ['cookie', 'CookieParams']]) {
    const fields = paramsAt(location);
    if (fields.length) add(suffix, shape(fields.map(param => field(String(param.name), param, 0, location === 'path' || param.required === true))), 0);
  }
  if (!v2 && op.requestBody !== undefined) {
    const body = follow(op.requestBody);
    const label = !body ? 'Request body · required status unknown' : body.required === true ? 'Required request body' : 'Optional request body';
    const content = entries(body?.content).map(([media, value]): [string, unknown] => [media, record(value).schema]);
    bodyMedia('RequestBody', content.length ? content : [['', undefined]], 0, label);
  } else if (v2) {
    for (const body of paramsAt('body')) bodyMedia('RequestBody', swaggerMedia(op.consumes ?? data.consumes, body.schema), 0, body.required === true ? 'Required request body' : 'Optional request body');
    const form = paramsAt('formData');
    if (form.length) {
      for (const [media] of swaggerMedia(op.consumes ?? data.consumes, undefined)) {
        add(`RequestBody${media ? mime(media) : 'UnspecifiedMedia'}`, shape(form.map(param => field(String(param.name), param, 0))), 0, `${form.some(param => param.required === true) ? 'Required' : 'Optional'} form body · ${media || 'media type not specified'}`);
      }
    }
  }
  const responses = entries(op.responses).filter(([status]) => !status.startsWith('x-'));
  if (!responses.length) note('No responses documented.');
  for (const [status, raw] of responses) {
    const response = follow(raw);
    const suffix = `Response${pascal(status) || 'Unspecified'}`;
    const label = `Response ${status}`;
    if (!response) { add(`${suffix}UnspecifiedMedia`, unknown('Response is invalid or has an unresolved reference.'), 1, label); continue; }
    const headers = entries(response.headers).map(([label, value]) => {
      const header = follow(value);
      return header ? field(label, header, 1) : `${key(label)}?: ${unknown('Header is invalid or has an unresolved reference.')};`;
    });
    if (headers.length) add(`${suffix}Headers`, shape(headers), 1, `${label} headers`);
    const content = v2 ? response.schema !== undefined || entries(response.examples).length > 0
      ? swaggerMedia(op.produces ?? data.produces ?? Object.keys(record(response.examples)), response.schema) : []
      : entries(response.content).map(([media, value]): [string, unknown] => [media, record(value).schema]);
    if (content.length) bodyMedia(suffix, content, 1, label, responses.length === 1 && /^2\d\d$/.test(status) && content.length === 1);
    else note(`${label}: no body documented.`);
  }

  // Compare direction-specific definitions, then propagate differences through references.
  const dependents: Set<number>[] = [];
  const changed: number[] = [];
  for (let i = 0; i < refs.length; i++) {
    const entry = refs[i];
    entry.types = [render(references[entry.ref], 0), render(references[entry.ref], 1)];
    if (entry.types[0] !== entry.types[1]) changed.push(i);
    for (const [, target] of entry.types[0].matchAll(marker)) (dependents[+target] ??= new Set()).add(i);
  }
  for (const i of changed) {
    if (refs[i].split) continue;
    refs[i].split = true;
    for (const dependent of dependents[i] ?? []) if (!refs[dependent].split) changed.push(dependent);
  }
  for (const entry of [...refs].sort((a, b) => a.ref < b.ref ? -1 : a.ref > b.ref ? 1 : 0)) {
    const segment = entry.ref.split('/').at(-1) ?? '';
    let decoded = segment;
    try { decoded = decodeURIComponent(segment).replace(/~1/g, '/').replace(/~0/g, '~'); } catch { /* Keep original name. */ }
    // ponytail: strip the manager-model M prefix only for this API path family.
    const base = pascal(/^\/api\/v\d+\/manager\//.test(operation.path) ? decoded.replace(/^M(?=[A-Z][a-z])/, '') : decoded) || 'ReferencedSchema';
    entry.names = entry.split ? [name(`${base}Request`), name(`${base}Response`)] : [name(base), ''];
  }

  // Only object properties and array/tuple elements can guard recursive aliases in TypeScript.
  // Walk unguarded edges first; cut only cycles that would produce an invalid alias.
  const emitted = new Map<string, { text: string; union: boolean }>();
  const pending = new Map<string, [number, Direction]>();
  const active = new Set<string>();
  function expand(text: string, direction: Direction): string {
    return text.replace(marker, (_, index: string, edge: string) => {
      const entry = refs[+index];
      const variant = entry.split ? direction : 0;
      const alias = entry.names[variant];
      if (edge === 'g') pending.set(alias, [+index, variant]);
      else {
        if (active.has(alias) || active.size >= 80) return unknown('Circular or deeply chained alias without object or array structure.');
        emit(+index, variant);
      }
      return alias;
    });
  }
  function emit(index: number, variant: Direction): void {
    const entry = refs[index];
    const alias = entry.names[variant];
    if (emitted.has(alias)) return;
    active.add(alias);
    const text = expand(entry.types[variant], variant);
    active.delete(alias);
    const union = /^\((?:"(?:[^"\\]|\\.)*"|true|false|null|-?\d[\deE.+-]*)(?: \| (?:"(?:[^"\\]|\\.)*"|true|false|null|-?\d[\deE.+-]*))+\)$/.test(text);
    const literals = union ? text.slice(1, -1).match(/"(?:[^"\\]|\\.)*"|true|false|null|-?\d[\deE.+-]*/g) : null;
    emitted.set(alias, { text: `export type ${alias} =${literals ? `\n  | ${literals.join('\n  | ')}` : ` ${text}`};`, union });
  }
  const result = output.flatMap(({ text, direction }) => {
    const expanded = expand(text, direction);
    return text.startsWith('\x00') ? [] : [expanded];
  });
  for (const [index, variant] of pending.values()) emit(index, variant);
  const definitions = [...emitted.values()];
  return [...result, ...definitions.filter(entry => !entry.union).map(entry => entry.text), ...definitions.filter(entry => entry.union).map(entry => entry.text)].join('\n\n') + '\n';
}
