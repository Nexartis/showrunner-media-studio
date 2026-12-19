// SPDX-License-Identifier: MIT
import { describe, expect, it, vi } from 'vitest';
import {
	pauseAllDocumentMedia,
	pauseAndReleaseMedia,
	releaseMediaOnDestroy
} from '../../src/lib/studio/media-cleanup';

function makeFakeMedia(src = '/api/local/show-compiler/media?comp=comp-24') {
	let attrSrc: string | null = src;
	const calls: string[] = [];
	const el = {
		muted: false,
		srcObject: {} as MediaProvider | null,
		pause: vi.fn(() => {
			calls.push('pause');
		}),
		removeAttribute: vi.fn((name: string) => {
			calls.push(`removeAttribute:${name}`);
			if (name === 'src') attrSrc = null;
		}),
		getAttribute: vi.fn((name: string) => (name === 'src' ? attrSrc : null)),
		load: vi.fn(() => {
			calls.push('load');
		})
	};
	return { el: el as unknown as HTMLMediaElement, spy: el, calls };
}

describe('media-cleanup', () => {
	it('pauses, mutes, clears src/srcObject, and calls load in order', () => {
		const { el, spy, calls } = makeFakeMedia();
		pauseAndReleaseMedia(el);
		expect(spy.muted).toBe(true);
		expect(spy.srcObject).toBeNull();
		expect(spy.getAttribute('src')).toBeNull();
		expect(calls).toEqual(['pause', 'removeAttribute:src', 'load']);
	});

	it('tolerates null, undefined, and throwing media methods', () => {
		expect(() => pauseAndReleaseMedia(null)).not.toThrow();
		expect(() => pauseAndReleaseMedia(undefined)).not.toThrow();
		const broken = {
			pause: vi.fn(() => {
				throw new Error('not implemented');
			}),
			removeAttribute: vi.fn(),
			load: vi.fn(() => {
				throw new Error('detached');
			}),
			muted: false,
			srcObject: null
		} as unknown as HTMLMediaElement;
		expect(() => pauseAndReleaseMedia(broken)).not.toThrow();
		expect(broken.pause).toHaveBeenCalledTimes(1);
		expect(broken.removeAttribute).toHaveBeenCalledWith('src');
		expect(broken.load).toHaveBeenCalledTimes(1);
	});

	it('releases every video and audio element returned by root.querySelectorAll', () => {
		const first = makeFakeMedia('/a.mp4');
		const second = makeFakeMedia('/b.mp3');
		const root = {
			querySelectorAll: vi.fn(() => [first.el, second.el])
		} as unknown as ParentNode;

		pauseAllDocumentMedia(root);
		expect(root.querySelectorAll).toHaveBeenCalledWith('video, audio');
		expect(first.spy.pause).toHaveBeenCalledTimes(1);
		expect(first.spy.load).toHaveBeenCalledTimes(1);
		expect(second.spy.pause).toHaveBeenCalledTimes(1);
		expect(second.spy.load).toHaveBeenCalledTimes(1);
		expect(() => pauseAllDocumentMedia(null)).not.toThrow();
	});

	it('releases the media element when releaseMediaOnDestroy is torn down', () => {
		const { el, spy } = makeFakeMedia();
		const action = releaseMediaOnDestroy(el);
		expect(spy.pause).not.toHaveBeenCalled();
		action.destroy();
		expect(spy.pause).toHaveBeenCalledTimes(1);
		expect(spy.removeAttribute).toHaveBeenCalledWith('src');
		expect(spy.load).toHaveBeenCalledTimes(1);
	});
});
