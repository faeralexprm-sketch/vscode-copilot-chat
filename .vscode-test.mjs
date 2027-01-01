/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
import { defineConfig } from '@vscode/test-cli';
import { readFileSync, writeFileSync } from 'fs';
import { dirname, resolve } from 'path';
import { loadEnvFile } from 'process';
import { fileURLToPath } from 'url';

const isSanity = process.argv.includes('--sanity');
const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

if (isSanity) {
	loadEnvFile(resolve(__dirname, '.env'));
}

const packageJsonPath = resolve(__dirname, 'package.json');
const raw = readFileSync(packageJsonPath, 'utf8');
const pkg = JSON.parse(raw);

// `@vscode/test-cli` cannot resolve an engine range that has a date suffix, so strip it.
// Only touch the tracked `package.json` when there is actually something to strip: rewriting it
// unconditionally leaves the working tree dirty if the test run is killed before we restore it.
const engineVersion = pkg.engines.vscode;
const engineVersionWithoutDate = engineVersion.split('-')[0];
if (engineVersionWithoutDate !== engineVersion) {
	const restore = () => {
		try {
			if (readFileSync(packageJsonPath, 'utf8') !== raw) {
				writeFileSync(packageJsonPath, raw);
			}
		} catch {
			// Best effort: the test run is already failing, don't mask the real error.
		}
	};

	pkg.engines.vscode = engineVersionWithoutDate;
	writeFileSync(packageJsonPath, JSON.stringify(pkg, null, '\t'));

	// Restore on every way out, including signals, so a killed run cannot leave a dirty tree behind.
	process.on('exit', restore);
	for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
		process.on(signal, () => {
			restore();
			process.exit(1);
		});
	}
}

const isRecoveryBuild = !pkg.version.endsWith('.0');

export default defineConfig({
	files: __dirname + (isSanity ? '/dist/sanity-test-extension.js' : '/dist/test-extension.js'),
	version: isRecoveryBuild ? 'stable' : 'insiders-unreleased',
	launchArgs: [
		'--disable-extensions',
		'--profile-temp'
	],
	mocha: {
		ui: 'tdd',
		color: true,
		forbidOnly: !!process.env.CI,
		timeout: 5000
	}
});
