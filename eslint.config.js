import js from '@eslint/js';
import prettier from 'eslint-config-prettier';
import svelte from 'eslint-plugin-svelte';
import globals from 'globals';
import tseslint from 'typescript-eslint';

export default tseslint.config(
	{
		ignores: [
			'.svelte-kit/**',
			'.media-studio/**',
			'build/**',
			// Generated, not authored: the desktop runtime tree is assembled by
			// scripts/desktop-runtime.mjs and staged into the .app.
			'desktop/package/runtime/**',
			// Built bundles are never authored sources.
			'**/*.app/**',
			'desktop/dist/**',
			'dist/**',
			'dist-ci/**',
			'worker-configuration.d.ts',
			'workers/generation/worker-configuration.d.ts',
			'workers/quality/worker-configuration.d.ts'
		]
	},
	js.configs.recommended,
	...tseslint.configs.recommended,
	...svelte.configs.recommended,
	prettier,
	{
		languageOptions: {
			globals: { ...globals.browser, ...globals.node, ...globals.worker },
			parserOptions: { tsconfigRootDir: import.meta.dirname }
		},
		rules: { '@typescript-eslint/no-explicit-any': 'off' }
	},
	{
		files: ['**/*.svelte', '**/*.svelte.ts'],
		languageOptions: { parserOptions: { parser: tseslint.parser } }
	}
);
