/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { beforeEach, describe, expect, it, vi } from 'vitest';

const { mockExecuteCommand } = vi.hoisted(() => ({
	mockExecuteCommand: vi.fn<(command: string, ...args: unknown[]) => Promise<unknown>>(),
}));

vi.mock('vscode', () => ({
	commands: {
		executeCommand: (command: string, ...args: unknown[]) => mockExecuteCommand(command, ...args),
	},
}));

import { RunCommandExecutionServiceImpl } from '../../vscode/runCommandExecutionServiceImpl';
import { NullTelemetryService } from '../../../telemetry/common/nullTelemetryService';
import { TelemetryEventMeasurements, TelemetryEventProperties } from '../../../telemetry/common/telemetry';

class RecordingTelemetryService extends NullTelemetryService {
	public readonly events: { name: string; properties?: TelemetryEventProperties; measurements?: TelemetryEventMeasurements }[] = [];

	override sendMSFTTelemetryEvent(eventName: string, properties?: TelemetryEventProperties, measurements?: TelemetryEventMeasurements): void {
		this.events.push({ name: eventName, properties, measurements });
	}

	public get eventNames(): string[] {
		return this.events.map(e => e.name);
	}
}

describe('RunCommandExecutionServiceImpl', () => {
	let telemetryService: RecordingTelemetryService;
	let service: RunCommandExecutionServiceImpl;

	beforeEach(() => {
		mockExecuteCommand.mockReset();
		telemetryService = new RecordingTelemetryService();
		service = new RunCommandExecutionServiceImpl(telemetryService);
	});

	it('returns the value produced by the command', async () => {
		mockExecuteCommand.mockResolvedValue('command-result');

		const result = await service.executeCommand('my.command', 1, 2);

		expect(result).toBe('command-result');
		expect(mockExecuteCommand).toHaveBeenCalledWith('my.command', 1, 2);
	});

	it('reports success only after the command has completed', async () => {
		let resolveCommand!: (value: string) => void;
		mockExecuteCommand.mockReturnValue(new Promise<string>(resolve => { resolveCommand = resolve; }));

		const pending = service.executeCommand('my.command');

		// The command has not finished yet, so success must not have been reported.
		expect(telemetryService.eventNames).not.toContain('automaticCommandExecutedSucceeded');

		resolveCommand('done');
		await pending;

		expect(telemetryService.eventNames).toEqual(['automaticCommandExecutedSucceeded']);
	});

	it('reports failure for a rejected command and propagates the error', async () => {
		mockExecuteCommand.mockRejectedValue(new Error('boom'));

		await expect(service.executeCommand('my.command')).rejects.toThrow('boom');

		expect(telemetryService.eventNames).toEqual(['automaticCommandExecutedFailed']);
		expect(telemetryService.events[0].properties?.['command']).toBe('my.command');
	});

	it('reports failure for a command that throws synchronously', async () => {
		mockExecuteCommand.mockImplementation(() => { throw new Error('sync-boom'); });

		await expect(service.executeCommand('my.command')).rejects.toThrow('sync-boom');

		expect(telemetryService.eventNames).toEqual(['automaticCommandExecutedFailed']);
	});
});
