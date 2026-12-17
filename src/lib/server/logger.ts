// SPDX-License-Identifier: MIT
type LogFields = Record<string, string | number | boolean | null | undefined>;

function emit(
	level: 'debug' | 'info' | 'warn' | 'error',
	message: string,
	fields: LogFields = {}
): void {
	const record = JSON.stringify({
		level,
		message,
		service: 'musicvideoshow-media-studio',
		timestamp: new Date().toISOString(),
		...fields
	});
	if (level === 'error') console.error(record);
	else if (level === 'warn') console.warn(record);
	else console.log(record);
}

export const logger = {
	debug: (message: string, fields?: LogFields) => emit('debug', message, fields),
	info: (message: string, fields?: LogFields) => emit('info', message, fields),
	warn: (message: string, fields?: LogFields) => emit('warn', message, fields),
	error: (message: string, fields?: LogFields) => emit('error', message, fields)
};
