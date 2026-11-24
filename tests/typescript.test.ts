import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { extract, operations, validateDocument, type ObjectValue } from '../src/contract.ts';
import { exportTypeScript } from '../src/typescript.ts';

const ref = (name: string) => ({ $ref: `#/components/schemas/${name}` });
const media = (schema: unknown) => ({ schema });
const string = { type: 'string' };
const integer = { type: 'integer' };
const info = { title: 'TypeScript test', version: '1' };
function generate(document: ObjectValue): string {
  const doc = validateDocument({ info, ...document });
  return exportTypeScript(extract(doc, operations(doc)[0]));
}
function strict(source: string, assertions = ''): void {
  const dir = mkdtempSync(join(tmpdir(), 'swagger-types-'));
  try {
    const file = join(dir, 'export.ts');
    writeFileSync(file, `${source}\n${assertions}`);
    execFileSync(process.execPath, ['node_modules/typescript/bin/tsc', '--strict', '--noEmit', '--skipLibCheck', file], { encoding: 'utf8' });
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

test('OpenAPI 3.1 preserves endpoint scopes, media, recursive direction-specific types and safe source text', () => {
  const code = generate({
    openapi: '3.1.0',
    paths: { '/nodes/{id}': {
      parameters: [{ in: 'query', name: 'limit', schema: string }],
      post: {
        security: [{ token: [] }],
        parameters: [
          { in: 'path', name: 'id', schema: integer },
          { in: 'query', name: 'limit', schema: { ...integer, minimum: 1 } },
          { in: 'header', name: 'If-Match', schema: string },
        ],
        requestBody: { $ref: '#/components/requestBodies/Node' },
        responses: {
          '200': { $ref: '#/components/responses/Node' },
          '204': { description: 'No content' },
          '4XX': { content: { 'application/json': { example: { sampled: true } } } },
          default: { content: { 'application/problem+json': media({ $ref: 'https://example.test/*/x*/\nlet nope = 1' }) } },
        },
      },
    } },
    components: {
      requestBodies: { Node: { content: { 'application/json': media(ref('Envelope')) } } },
      responses: { Node: { headers: { 'Retry-After': { required: true, schema: integer } }, content: { 'application/json': media(ref('Envelope')), 'text/plain': media(string) } } },
      schemas: {
        Envelope: { type: 'object', required: ['node', 'collision', 'other'], properties: { node: ref('Node'), collision: ref('meta-a'), other: ref('meta_a'), shared: ref('Shared') } },
        Node: {
          type: 'object', additionalProperties: false, required: ['id', 'password', 'label'],
          properties: {
            id: { ...integer, readOnly: true }, password: { ...string, writeOnly: true },
            label: { type: ['string', 'null'], enum: ['a', 'b', null] },
            children: { type: 'array', items: ref('Node') }, 'odd\u2028key': { const: 'a\u2028b' },
            exclusive: { oneOf: [{ const: 'a' }, { const: 'b' }] },
          },
        },
        'meta-a': { type: 'string', pattern: '*/\nnope' }, meta_a: integer,
        Shared: { type: 'object', additionalProperties: integer },
      },
    },
  });
  assert.match(code, /Optional request body · application\/json/);
  assert.match(code, /Response 204: no body documented/);
  assert.match(code, /oneOf approximated/);
  assert.match(code, /No usable schema documented/);
  assert.match(code, /Reference not resolved/);
  assert.match(code, /export type MetaA_2/);
  assert.match(code, /export type Shared =/);
  assert.doesNotMatch(code, /sampled|Authorization|SharedRequest|export type PostNodesIdResponse204/);
  strict(code, `
const request: PostNodesIdRequestBodyJson = { node: { password: 'x', label: null }, collision: '', other: 1 };
const response: PostNodesIdResponse200Json = { node: { id: 1, label: 'b', children: [{ id: 2, label: 'a' }] }, collision: '', other: 1 };
const query: PostNodesIdQueryParams = { limit: 1 };
const path: PostNodesIdPathParams = { id: 1 };
const headers: PostNodesIdResponse200Headers = { 'Retry-After': 1 };
const text: PostNodesIdResponse200Text = '';
// @ts-expect-error required nullable field cannot be omitted
const missing: NodeRequest = { password: 'x' };
// @ts-expect-error read-only property does not belong in request
const readonlyRequest: NodeRequest = { id: 1, password: 'x', label: null };
// @ts-expect-error write-only property does not belong in response
const writeonlyResponse: NodeResponse = { id: 1, password: 'x', label: null };
// @ts-expect-error enum value is not documented
const wrongEnum: NodeResponse = { id: 1, label: 'c' };
`);
});

test('single manager response copies clean model declarations without an endpoint alias', () => {
  const code = generate({
    openapi: '3.0.3', paths: { '/api/v1/manager/settings/staff/panel-roles/': { get: { responses: {
      '200': { content: { 'application/json': media({ type: 'array', items: ref('MPanelRoleListResponse') }) } },
    } } } },
    components: { schemas: {
      MPanelRoleListResponse: { type: 'object', required: ['id', 'permissions', 'staffs'], properties: {
        id: { ...string, format: 'uuid' }, title: { ...string, maxLength: 60 },
        permissions: { type: 'array', items: ref('PermissionsEnum') }, staffs: { type: 'array', items: ref('MPanelRoleStaffResponse') },
      } },
      MPanelRoleStaffResponse: { type: 'object', required: ['staff_count'], properties: { staff_count: integer } },
      PermissionsEnum: { ...string, enum: ['DASHBOARD', 'USER_MANAGEMENT'] },
    } },
  });
  assert.equal(code, `export type PanelRoleListResponse = {
  id: string;
  title?: string;
  permissions: PermissionsEnum[];
  staffs: PanelRoleStaffResponse[];
};

export type PanelRoleStaffResponse = {
  staff_count: number;
};

export type PermissionsEnum =
  | "DASHBOARD"
  | "USER_MANAGEMENT";
`);
  strict(code, `const rows: PanelRoleListResponse[] = [{ id: '', permissions: ['DASHBOARD'], staffs: [{ staff_count: 1 }] }];`);
});

test('Swagger 2.0 keeps consumed and produced media, form data, and response headers', () => {
  const code = generate({
    swagger: '2.0', consumes: ['multipart/form-data'], produces: ['text/plain', 'application/json'],
    paths: { '/upload': { post: {
      parameters: [{ in: 'formData', name: 'file', type: 'file', required: true }, { in: 'formData', name: 'label', type: 'string' }],
      responses: { '200': { schema: { $ref: '#/definitions/Result' }, headers: { 'X-Count': { type: 'integer' } } }, '204': { description: 'No content' } },
    } } },
    definitions: { Result: { type: 'object', required: ['label'], properties: { label: { type: 'string', 'x-nullable': true } } } },
  });
  assert.match(code, /Required form body · multipart\/form-data/);
  strict(code, `
const body: PostUploadRequestBodyMultipartFormData = { file: new Uint8Array() };
const json: PostUploadResponse200Json = { label: null };
const text: PostUploadResponse200Text = { label: '' };
const headers: PostUploadResponse200Headers = { 'X-Count': 1 };
`);
});

test('OpenAPI 3.0 handles nullable, composition, and unsupported alias cycles', () => {
  const code = generate({
    openapi: '3.0.3', paths: { '/': { get: { responses: { '200': { content: { 'application/json': media(ref('Root')) } } } } } },
    components: { schemas: {
      Root: { allOf: [{ type: 'object', required: ['nullable', 'mixed'], properties: { nullable: { type: 'integer', nullable: true }, mixed: { anyOf: [string, integer] }, unsafe: ref('A'), recursive: ref('B') } }, { type: 'object', properties: { yes: { type: 'boolean' } } }] },
      A: ref('Alias'), Alias: ref('A'), B: { anyOf: [ref('C'), string] }, C: { type: 'array', items: ref('B') },
    } },
  });
  assert.match(code, /Circular or deeply chained alias/);
  strict(code, `const value: Root = { nullable: null, mixed: 'yes', recursive: ['nested', ['also nested']] };`);
});
