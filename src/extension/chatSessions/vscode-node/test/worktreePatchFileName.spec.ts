/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import path from 'path';
import { describe, expect, it } from 'vitest';
import { getWorktreePatchFileName } from '../chatSessionWorktreeServiceImpl';

describe('getWorktreePatchFileName', () => {
	it('flattens the branch name instead of creating nested directories', () => {
		// Every Copilot session branch looks like this, and `.git/copilot/` does not exist.
		expect(getWorktreePatchFileName('copilot/my-feature')).toBe('copilot-my-feature');
		expect(getWorktreePatchFileName('me/copilot/worktree-2026-01-01T00-00-00')).toBe('me-copilot-worktree-2026-01-01T00-00-00');
	});

	it('never produces a path that escapes the target directory', () => {
		for (const branchName of ['../../etc/passwd', '..\\..\\windows\\system32', '/absolute/path', 'a/../../b']) {
			const fileName = getWorktreePatchFileName(branchName);
			expect(path.basename(fileName)).toBe(fileName);
			expect(fileName.includes('/')).toBe(false);
			expect(fileName.includes('\\')).toBe(false);
			expect(fileName.startsWith('.')).toBe(false);
			expect(fileName).not.toBe('..');
		}
	});

	it('strips characters that are invalid or confusing in a file name', () => {
		expect(getWorktreePatchFileName('feature/foo bar:baz*?')).toBe('feature-foo-bar-baz');
		expect(getWorktreePatchFileName('branch\u0000with\u0001control')).toBe('branch-with-control');
	});

	it('falls back to a fixed name when nothing usable is left', () => {
		expect(getWorktreePatchFileName('')).toBe('worktree');
		expect(getWorktreePatchFileName('///')).toBe('worktree');
		expect(getWorktreePatchFileName('...')).toBe('worktree');
	});

	it('keeps the file name short enough for the file system', () => {
		const fileName = getWorktreePatchFileName('copilot/' + 'a'.repeat(500));
		expect(fileName.length).toBeLessThanOrEqual(100);
	});
});
