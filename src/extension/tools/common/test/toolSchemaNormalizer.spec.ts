/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { describe, expect, it } from 'vitest';
import { OpenAiFunctionTool } from '../../../../platform/networking/common/fetch';
import { normalizeToolSchema } from '../toolSchemaNormalizer';

function makeTool(name: string, parameters?: Record<string, unknown>, description = 'A tool'): OpenAiFunctionTool {
	return {
		type: 'function',
		function: {
			name,
			description,
			...(parameters ? { parameters } : {}),
		},
	} as OpenAiFunctionTool;
}

describe('normalizeToolSchema', () => {
	it('returns undefined when there are no tools', () => {
		expect(normalizeToolSchema('gpt-4o', undefined)).toBeUndefined();
		expect(normalizeToolSchema('gpt-4o', [])).toBeUndefined();
	});

	it('does not mutate the input tools', () => {
		const tool = makeTool('my_tool', { type: 'object', properties: {} }, '');
		const snapshot = JSON.parse(JSON.stringify(tool));

		normalizeToolSchema('gpt-4o', [tool]);

		expect(tool).toEqual(snapshot);
	});

	it('leaves a tool without parameters alone', () => {
		const [tool] = normalizeToolSchema('claude-3.5', [makeTool('my_tool')])!;

		expect(tool.function.parameters).toBeUndefined();
	});

	it('replaces parameters that are not an object schema with an empty object schema', () => {
		const fixes: string[] = [];
		const [tool] = normalizeToolSchema('claude-3.5', [
			makeTool('my_tool', { type: 'array' }),
		], (_tool, rule) => fixes.push(rule))!;

		expect(tool.function.parameters).toEqual({ type: 'object', properties: {} });
		expect(fixes).toContain('schema must be an object if present');
	});

	it('adds a description when the tool has none', () => {
		const fixes: string[] = [];
		const [tool] = normalizeToolSchema('claude-3.5', [makeTool('my_tool', { type: 'object', properties: {} }, '')], (_tool, rule) => fixes.push(rule))!;

		expect(tool.function.description).toBe('No description provided');
		expect(fixes).toContain('schema description may not be empty');
	});

	it('drops `required` entries that are not declared in `properties`', () => {
		const fixes: string[] = [];
		const [tool] = normalizeToolSchema('claude-3.5', [
			makeTool('my_tool', {
				type: 'object',
				properties: { a: { type: 'string' } },
				required: ['a', 'missing'],
			}),
		], (_tool, rule) => fixes.push(rule))!;

		const parameters = tool.function.parameters as { required?: string[] };
		expect(parameters.required).toEqual(['a']);
		expect(fixes).toContain('object has required property \'missing\' that is not defined');
	});

	it('strips unsupported top level keywords', () => {
		const [tool] = normalizeToolSchema('claude-3.5', [
			makeTool('my_tool', {
				type: 'object',
				properties: { a: { type: 'string' } },
				oneOf: [{ type: 'object' }],
			}),
		])!;

		expect(tool.function.parameters).not.toHaveProperty('oneOf');
		expect(tool.function.parameters).toHaveProperty('properties');
	});

	it('truncates long descriptions for gpt-4 family models only', () => {
		const longDescription = 'x'.repeat(2000);
		const parameters = { type: 'object', properties: { a: { type: 'string', description: longDescription } } };

		const fixes: string[] = [];
		const [gpt4Tool] = normalizeToolSchema('gpt-4o', [makeTool('my_tool', parameters)], (_tool, rule) => fixes.push(rule))!;
		const gpt4Properties = gpt4Tool.function.parameters as { properties: { a: { description: string } } };
		expect(gpt4Properties.properties.a.description.length).toBe(1024);
		expect(fixes.some(fix => fix.includes('truncated to 1024 chars'))).toBe(true);

		const [claudeTool] = normalizeToolSchema('claude-3.5', [makeTool('my_tool', parameters)])!;
		const claudeProperties = claudeTool.function.parameters as { properties: { a: { description: string } } };
		expect(claudeProperties.properties.a.description).toBe(longDescription);
	});

	it('converts nullable type unions for Gemini models', () => {
		const fixes: string[] = [];
		const [tool] = normalizeToolSchema('gemini-3-pro', [
			makeTool('my_tool', {
				type: 'object',
				properties: { a: { type: ['string', 'null'] } },
			}),
		], (_tool, rule) => fixes.push(rule))!;

		const properties = (tool.function.parameters as { properties: { a: Record<string, unknown> } }).properties;
		expect(properties.a).toEqual({ type: 'string', nullable: true });
		expect(fixes.some(fix => fix.includes('converted nullable type array'))).toBe(true);
	});

	it('rewrites tuple-style array items for draft 2020-12 models', () => {
		const [tool] = normalizeToolSchema('claude-3.5', [
			makeTool('my_tool', {
				type: 'object',
				properties: { a: { type: 'array', items: [{ type: 'string' }, { type: 'number' }] } },
			}),
		])!;

		const properties = (tool.function.parameters as { properties: { a: { items: unknown } } }).properties;
		expect(properties.a.items).toHaveProperty('anyOf');
	});

	it('throws for an array schema without items, with a message that names the tool', () => {
		expect(() => normalizeToolSchema('claude-3.5', [
			makeTool('broken_tool', {
				type: 'object',
				properties: { a: { type: 'array' } },
			}),
		])).toThrow(/broken_tool/);
	});
});
