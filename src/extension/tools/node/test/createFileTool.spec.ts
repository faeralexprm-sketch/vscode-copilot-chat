/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import type * as vscode from 'vscode';
import { IFileSystemService } from '../../../../platform/filesystem/common/fileSystemService';
import { MockFileSystemService } from '../../../../platform/filesystem/node/test/mockFileSystemService';
import { ITestingServicesAccessor } from '../../../../platform/test/node/services';
import { TestWorkspaceService } from '../../../../platform/test/node/testWorkspaceService';
import { IWorkspaceService } from '../../../../platform/workspace/common/workspaceService';
import { createTextDocumentData } from '../../../../util/common/test/shims/textDocument';
import { CancellationToken } from '../../../../util/vs/base/common/cancellation';
import { URI } from '../../../../util/vs/base/common/uri';
import { SyncDescriptor } from '../../../../util/vs/platform/instantiation/common/descriptors';
import { ChatResponseTextEditPart } from '../../../../vscodeTypes';
import { createExtensionUnitTestingServices } from '../../../test/node/services';
import { MockChatResponseStream } from '../../../test/node/testHelpers';
import { ToolName } from '../../common/toolNames';
import { CopilotToolMode } from '../../common/toolsRegistry';
import { IToolsService } from '../../common/toolsService';
import { ICreateFileParams } from '../createFileTool';

const existingFileUri = URI.file('/workspace/existing.ts');

describe('CreateFileTool', () => {
	let accessor: ITestingServicesAccessor;
	let mockFs: MockFileSystemService;
	let stream: MockChatResponseStream;
	let parts: vscode.ExtendedChatResponsePart[];

	beforeAll(() => {
		const existingDoc = createTextDocumentData(existingFileUri, 'export const existing = 1;', 'typescript').document;

		const services = createExtensionUnitTestingServices();
		services.define(IWorkspaceService, new SyncDescriptor(TestWorkspaceService, [[URI.file('/workspace')], [existingDoc]]));
		accessor = services.createTestingAccessor();
	});

	afterAll(() => {
		accessor.dispose();
	});

	beforeEach(() => {
		mockFs = accessor.get(IFileSystemService) as MockFileSystemService;
		parts = [];
		stream = new MockChatResponseStream(part => parts.push(part));
	});

	async function invoke(params: ICreateFileParams) {
		const toolsService = accessor.get(IToolsService);
		// `CreateFileTool` needs the prompt context (it writes through `stream`), so it has to be
		// resolved before it is invoked.
		toolsService.getCopilotTool(ToolName.CreateFile)?.resolveInput?.(params, { stream } as never, CopilotToolMode.FullContext);
		return toolsService.invokeTool(ToolName.CreateFile, { input: params, toolInvocationToken: null as never }, CancellationToken.None);
	}

	function textEditParts(): ChatResponseTextEditPart[] {
		return parts.filter((part): part is ChatResponseTextEditPart => part instanceof ChatResponseTextEditPart);
	}

	test('rejects input without content', async () => {
		await expect(invoke({ filePath: '/workspace/new.ts' } as ICreateFileParams))
			.rejects.toThrow(/filePath and content are required/);
	});

	test('rejects input without a file path', async () => {
		await expect(invoke({ filePath: '', content: 'export const x = 1;' }))
			.rejects.toThrow(/Invalid file path/);
	});

	test('refuses to overwrite a file that already exists', async () => {
		mockFs.mockFile(existingFileUri, 'export const existing = 1;');

		await expect(invoke({ filePath: existingFileUri.fsPath, content: 'export const replacement = 2;' }))
			.rejects.toThrow(/File already exists/);
	});

	test('emits an insert edit and then marks the edit as done', async () => {
		const newFileUri = URI.file('/workspace/new.ts');

		await invoke({ filePath: newFileUri.fsPath, content: 'export const created = 42;' });

		const editParts = textEditParts();
		expect(editParts.length).toBeGreaterThanOrEqual(2);

		const insertPart = editParts[0];
		expect(insertPart.uri.fsPath).toBe(newFileUri.fsPath);
		expect(insertPart.edits[0].newText).toBe('export const created = 42;');

		// The trailing part closes the edit so the UI stops showing it as in-progress.
		expect(editParts[editParts.length - 1].isDone).toBe(true);
	});

	test('strips a leading filepath comment from the content', async () => {
		const newFileUri = URI.file('/workspace/new2.ts');
		const content = `// filepath: ${newFileUri.fsPath}\nexport const created = 42;`;

		await invoke({ filePath: newFileUri.fsPath, content });

		const insertPart = textEditParts().find(part => !part.isDone);
		expect(insertPart).toBeDefined();
		expect(insertPart!.edits[0].newText).toBe('export const created = 42;');
	});
});
