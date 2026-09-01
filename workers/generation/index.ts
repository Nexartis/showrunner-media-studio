// eslint-disable-next-line @typescript-eslint/triple-slash-reference
/// <reference path="./worker-configuration.d.ts" />
import { consumeGenerationQueue } from './queue';

export { GenerationWorkflow } from './workflow';

export default {
	queue: consumeGenerationQueue
} satisfies ExportedHandler<GenerationEnv, unknown>;
