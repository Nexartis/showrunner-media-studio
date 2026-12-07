// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
import { createHash } from 'node:crypto';
import type { ComfyWorkflowView } from '../dj-mix/comfy.ts';
export type ComfyGraph = Record<string, { class_type: string; inputs: Record<string, unknown> }>;
export interface ComfyWorkflowDefinition {
	view: Omit<ComfyWorkflowView, 'status' | 'reason'>;
	graph: ComfyGraph;
	bindings: Record<string, { nodeId: string; input: string }>;
	modelBindings: Array<{ nodeId: string; input: string; model: string }>;
	outputNodeId: string;
}
export const COMFY_COMPUTE_COST = {
	kind: 'unquoted_compute' as const,
	currency: 'USD' as const,
	message: 'Compute is billed by the selected runtime. No exact price or spending cap is quoted.'
};
export function comfyCanonical(value: unknown): string {
	if (Array.isArray(value)) return '[' + value.map(comfyCanonical).join(',') + ']';
	if (value && typeof value === 'object')
		return (
			'{' +
			Object.entries(value)
				.sort(([a], [b]) => a.localeCompare(b))
				.map(([k, v]) => JSON.stringify(k) + ':' + comfyCanonical(v))
				.join(',') +
			'}'
		);
	return JSON.stringify(value) ?? 'null';
}
export function comfyHash(value: unknown): string {
	return createHash('sha256').update(comfyCanonical(value)).digest('hex');
}
const graph: ComfyGraph = {
	'1': {
		class_type: 'CheckpointLoaderSimple',
		inputs: { ckpt_name: 'v1-5-pruned-emaonly.safetensors' }
	},
	'2': { class_type: 'LoadImage', inputs: { image: 'SEED_INPUT' } },
	'3': {
		class_type: 'ImageScale',
		inputs: {
			image: ['2', 0],
			upscale_method: 'lanczos',
			width: 512,
			height: 288,
			crop: 'center'
		}
	},
	'4': { class_type: 'VAEEncode', inputs: { pixels: ['3', 0], vae: ['1', 2] } },
	'5': {
		class_type: 'RepeatLatentBatch',
		inputs: { samples: ['4', 0], amount: 16 }
	},
	'6': {
		class_type: 'ADE_PromptSchedulingLatents',
		inputs: {
			prompts: '0 = "coastal sunset", 15 = "moonlit ocean"',
			clip: ['1', 1],
			latent: ['5', 0],
			print_schedule: false,
			tensor_interp: 'lerp'
		}
	},
	'7': {
		class_type: 'CLIPTextEncode',
		inputs: { text: 'watermark, text, distorted', clip: ['1', 1] }
	},
	'8': {
		class_type: 'ADE_LoadAnimateDiffModel',
		inputs: { model_name: 'v3_sd15_mm.ckpt' }
	},
	'9': {
		class_type: 'ADE_ApplyAnimateDiffModelSimple',
		inputs: { motion_model: ['8', 0] }
	},
	'10': {
		class_type: 'ADE_UseEvolvedSampling',
		inputs: {
			model: ['1', 0],
			beta_schedule: 'autoselect',
			m_models: ['9', 0]
		}
	},
	'11': {
		class_type: 'KSampler',
		inputs: {
			model: ['10', 0],
			positive: ['6', 0],
			negative: ['7', 0],
			latent_image: ['5', 0],
			seed: 17421,
			steps: 12,
			cfg: 6,
			sampler_name: 'euler',
			scheduler: 'normal',
			denoise: 0.55
		}
	},
	'12': {
		class_type: 'VAEDecode',
		inputs: { samples: ['11', 0], vae: ['1', 2] }
	},
	'13': {
		class_type: 'SaveWEBM',
		inputs: {
			images: ['12', 0],
			filename_prefix: 'AIMVS/Solunaria',
			codec: 'vp9',
			fps: 8,
			crf: 24
		}
	}
};
// Authored API graph adaptation of Lightricks' pinned LTX-2.5 single-stage example.
// The official joint AV latent is sampled, but only the video is decoded/saved.
// No prompt enhancer, remote text API, custom LoRA, or generated soundtrack is used.
const ltx25Graph: ComfyGraph = {
	'1': {
		class_type: 'UNETLoader',
		inputs: {
			unet_name: 'ltx-2.5-22b-distilled-transformer-bf16.safetensors',
			weight_dtype: 'default'
		}
	},
	'2': { class_type: 'LoadImage', inputs: { image: 'SEED_INPUT' } },
	'3': {
		class_type: 'CLIPLoader',
		inputs: {
			clip_name: 'gemma4-12b-with-proj-ltx-2.5-bf16.safetensors',
			type: 'ltxv',
			device: 'default'
		}
	},
	'4': {
		class_type: 'VAELoader',
		inputs: { vae_name: 'ltx-2.5-video-vae-bf16.safetensors' }
	},
	'5': {
		class_type: 'VAELoader',
		inputs: { vae_name: 'ltx-2.5-audio-vae-bf16.safetensors' }
	},
	'6': {
		class_type: 'ImageScale',
		inputs: {
			image: ['2', 0],
			upscale_method: 'lanczos',
			width: 960,
			height: 544,
			crop: 'center'
		}
	},
	'7': {
		class_type: 'LTXVPreprocess',
		inputs: { image: ['6', 0], img_compression: 18 }
	},
	'8': {
		class_type: 'CLIPTextEncode',
		inputs: { clip: ['3', 0], text: 'A coastal scene evolves.' }
	},
	'9': { class_type: 'CLIPTextEncode', inputs: { clip: ['3', 0], text: '' } },
	'10': { class_type: 'PrimitiveInt', inputs: { value: 121 } },
	'11': { class_type: 'PrimitiveFloat', inputs: { value: 24 } },
	'12': {
		class_type: 'EmptyLTXVLatentVideo',
		inputs: { width: 960, height: 544, length: ['10', 0], batch_size: 1 }
	},
	'13': {
		class_type: 'LTXVImgToVideoInplace',
		inputs: {
			vae: ['4', 0],
			image: ['7', 0],
			latent: ['12', 0],
			strength: 0.7,
			bypass: false
		}
	},
	'14': {
		class_type: 'LTXVEmptyLatentAudio',
		inputs: {
			audio_vae: ['5', 0],
			frames_number: ['10', 0],
			frame_rate: ['11', 0],
			batch_size: 1
		}
	},
	'15': {
		class_type: 'LTXVConcatAVLatent',
		inputs: { video_latent: ['13', 0], audio_latent: ['14', 0] }
	},
	'16': {
		class_type: 'LTXVConditioning',
		inputs: { positive: ['8', 0], negative: ['9', 0], frame_rate: ['11', 0] }
	},
	'17': { class_type: 'RandomNoise', inputs: { noise_seed: 17421 } },
	'18': {
		class_type: 'CFGGuider',
		inputs: {
			model: ['1', 0],
			positive: ['16', 0],
			negative: ['16', 1],
			cfg: 1
		}
	},
	'19': {
		class_type: 'KSamplerSelect',
		inputs: { sampler_name: 'euler_ancestral' }
	},
	'20': {
		class_type: 'ManualSigmas',
		inputs: {
			sigmas: '1.0, 0.99375, 0.9875, 0.98125, 0.975, 0.909375, 0.725, 0.421875, 0.0'
		}
	},
	'21': {
		class_type: 'SamplerCustomAdvanced',
		inputs: {
			noise: ['17', 0],
			guider: ['18', 0],
			sampler: ['19', 0],
			sigmas: ['20', 0],
			latent_image: ['15', 0]
		}
	},
	'22': {
		class_type: 'LTXVSeparateAVLatent',
		inputs: { av_latent: ['21', 0] }
	},
	'23': {
		class_type: 'VAEDecodeTiled',
		inputs: {
			samples: ['22', 0],
			vae: ['4', 0],
			tile_size: 512,
			overlap: 64,
			temporal_size: 128,
			temporal_overlap: 32
		}
	},
	'24': {
		class_type: 'SaveWEBM',
		inputs: {
			images: ['23', 0],
			filename_prefix: 'AIMVS/Solunaria-LTX25',
			codec: 'vp9',
			fps: ['11', 0],
			crf: 24
		}
	}
};

// First/last guide topology from the pinned official Comfy core LTX-2.5 blueprint.
// Guides are conditioning, not an assurance of pixel-exact endpoints or preserved velocity.
const ltx25FlfGraph: ComfyGraph = structuredClone(ltx25Graph);
ltx25FlfGraph['13'] = {
	class_type: 'LTXVAddGuide',
	inputs: {
		positive: ['16', 0],
		negative: ['16', 1],
		vae: ['4', 0],
		latent: ['12', 0],
		image: ['7', 0],
		frame_idx: 0,
		strength: 0.7
	}
};
ltx25FlfGraph['25'] = {
	class_type: 'LoadImage',
	inputs: { image: 'END_SEED_INPUT' }
};
ltx25FlfGraph['26'] = {
	class_type: 'ImageScale',
	inputs: {
		image: ['25', 0],
		upscale_method: 'lanczos',
		width: 960,
		height: 544,
		crop: 'center'
	}
};
ltx25FlfGraph['27'] = {
	class_type: 'LTXVPreprocess',
	inputs: { image: ['26', 0], img_compression: 18 }
};
ltx25FlfGraph['28'] = {
	class_type: 'LTXVAddGuide',
	inputs: {
		positive: ['13', 0],
		negative: ['13', 1],
		vae: ['4', 0],
		latent: ['13', 2],
		image: ['27', 0],
		frame_idx: -1,
		strength: 0.7
	}
};
ltx25FlfGraph['15'].inputs.video_latent = ['28', 2];
ltx25FlfGraph['18'].inputs.positive = ['28', 0];
ltx25FlfGraph['18'].inputs.negative = ['28', 1];
ltx25FlfGraph['29'] = {
	class_type: 'LTXVCropGuides',
	inputs: {
		positive: ['28', 0],
		negative: ['28', 1],
		latent: ['22', 0]
	}
};
ltx25FlfGraph['23'].inputs.samples = ['29', 2];

const baseWorkflows: readonly ComfyWorkflowDefinition[] = [
	{
		view: {
			id: 'solunaria-sd15-prompt-travel',
			label: 'Seed image • AnimateDiff prompt travel',
			version: '1',
			workflowSha256: comfyHash(graph),
			modelId: 'sd15-animatediff-v3',
			kind: 'evolving_diffusion',
			seedRequired: true,
			settings: { frames: 16, fps: 8, width: 512, height: 288 },
			limits: { maxFrames: 16, minFrames: 8, width: 512, height: 512, fps: 24 },
			requirements: {
				nodeClasses: [...new Set(Object.values(graph).map((x) => x.class_type))],
				models: ['v1-5-pruned-emaonly.safetensors', 'v3_sd15_mm.ckpt']
			},
			cost: COMFY_COMPUTE_COST,
			provenance: {
				url: 'https://github.com/Kosinkadink/ComfyUI-AnimateDiff-Evolved/blob/9257651221002dcba0a12f9cff37e1944e58fb60/documentation/samples/README.md',
				revision: '9257651221002dcba0a12f9cff37e1944e58fb60',
				note: 'Authored adaptation of official prompt-travel example and pinned Gen2/scheduling node schemas. Adds seed img2img latent conditioning and core SaveWEBM. Not yet execution-verified; preflight exact runtime node/model inputs.'
			}
		},
		graph,
		bindings: {
			seedImage: { nodeId: '2', input: 'image' },
			width: { nodeId: '3', input: 'width' },
			height: { nodeId: '3', input: 'height' },
			frames: { nodeId: '5', input: 'amount' },
			fps: { nodeId: '13', input: 'fps' },
			promptSchedule: { nodeId: '6', input: 'prompts' },
			negativePrompt: { nodeId: '7', input: 'text' },
			seedNumber: { nodeId: '11', input: 'seed' }
		},
		modelBindings: [
			{
				nodeId: '1',
				input: 'ckpt_name',
				model: 'v1-5-pruned-emaonly.safetensors'
			},
			{ nodeId: '8', input: 'model_name', model: 'v3_sd15_mm.ckpt' }
		],
		outputNodeId: '13'
	},
	{
		view: {
			id: 'ltx25-seed-i2v-distilled-v1',
			label: 'LTX-2.5 • Seed image to silent video',
			version: '1',
			workflowSha256: comfyHash(ltx25Graph),
			modelId: 'ltx-2.5-22b-distilled',
			kind: 'image_to_video',
			seedRequired: true,
			settings: { frames: 121, fps: 24, width: 960, height: 544 },
			limits: {
				minFrames: 121,
				maxFrames: 233,
				width: 960,
				height: 544,
				fps: 24,
				dimensionMultiple: 32,
				frameMultiple: 8,
				frameOffset: 1,
				fpsOptions: [24]
			},
			requirements: {
				nodeClasses: [...new Set(Object.values(ltx25Graph).map((n) => n.class_type))],
				models: [
					'ltx-2.5-22b-distilled-transformer-bf16.safetensors',
					'gemma4-12b-with-proj-ltx-2.5-bf16.safetensors',
					'ltx-2.5-video-vae-bf16.safetensors',
					'ltx-2.5-audio-vae-bf16.safetensors'
				]
			},
			cost: COMFY_COMPUTE_COST,
			provenance: {
				url: 'https://github.com/Lightricks/ComfyUI-LTXVideo/blob/db476dacc1469b2f17ccc5735693916afcb6fac1/example_workflows/2.5/LTX-2.5_T2V_I2V_Single_Stage_Distilled.json',
				revision: 'db476dacc1469b2f17ccc5735693916afcb6fac1',
				note: 'Authored adaptation of official eight-step distilled joint AV sampling. Uses one narrative prompt and seed image at strength 0.7; video-only decode to silent SaveWEBM. No timed prompt travel or LoopingSampler. Node/model preflight does not establish render quality.'
			}
		},
		graph: ltx25Graph,
		bindings: {
			seedImage: { nodeId: '2', input: 'image' },
			width: { nodeId: '12', input: 'width' },
			height: { nodeId: '12', input: 'height' },
			frames: { nodeId: '10', input: 'value' },
			fps: { nodeId: '11', input: 'value' },
			prompt: { nodeId: '8', input: 'text' },
			negativePrompt: { nodeId: '9', input: 'text' },
			seedNumber: { nodeId: '17', input: 'noise_seed' }
		},
		modelBindings: [
			{
				nodeId: '1',
				input: 'unet_name',
				model: 'ltx-2.5-22b-distilled-transformer-bf16.safetensors'
			},
			{
				nodeId: '3',
				input: 'clip_name',
				model: 'gemma4-12b-with-proj-ltx-2.5-bf16.safetensors'
			},
			{
				nodeId: '4',
				input: 'vae_name',
				model: 'ltx-2.5-video-vae-bf16.safetensors'
			},
			{
				nodeId: '5',
				input: 'vae_name',
				model: 'ltx-2.5-audio-vae-bf16.safetensors'
			}
		],
		outputNodeId: '24'
	}
];

const ltxBase = baseWorkflows[1];
export const DEFAULT_COMFY_WORKFLOWS: readonly ComfyWorkflowDefinition[] = [
	...baseWorkflows,
	{
		...ltxBase,
		view: {
			...ltxBase.view,
			id: 'ltx25-first-last-distilled-v1',
			label: 'LTX-2.5 • First and last image bridge',
			workflowSha256: comfyHash(ltx25FlfGraph),
			endSeedRequired: true,
			requirements: {
				...ltxBase.view.requirements,
				nodeClasses: [...new Set(Object.values(ltx25FlfGraph).map((n) => n.class_type))]
			},
			provenance: {
				url: 'https://github.com/Comfy-Org/ComfyUI/blob/0072b8680dd2db0b6d68c06f718fa33bd92a728c/blueprints/First%20%26%20Last%20Frame%20to%20Video%20%28LTX-2.5%29.json',
				revision: '0072b8680dd2db0b6d68c06f718fa33bd92a728c',
				note: 'Authored adaptation of official first/last LTXVAddGuide topology at frame 0/-1, strength 0.7, guide cropping and eight-step distilled sampling. Existing verified BF16 weights; silent video output. Endpoint conditioning is not pixel-exact continuity or motion-vector continuation; no timed prompt schedule or audio conditioning.'
			}
		},
		graph: ltx25FlfGraph,
		bindings: {
			...ltxBase.bindings,
			endSeedImage: { nodeId: '25', input: 'image' }
		}
	}
];
