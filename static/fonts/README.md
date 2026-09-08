# Packaged finishing fonts

Media Studio ships the exact Inter regular and bold TrueType files used by the
native FFmpeg renderer. Startup verifies their SHA-256 digests before exposing
them to text overlays or the captions renderer; drift refuses locally instead
of selecting a machine-dependent system font.

The files were carried without modification from `nexartis-brand-labeler` at
commit `1b78723f1625cfdd9e096a80f71057659bd9dc6f`:

- `inter-400-normal.ttf`: `ab3e34ebd21c8f3c11a8d10945e881495a1914d37654c59e70a718b4864f2234`
- `inter-700-normal.ttf`: `6a2cf4109b855d6311e2ac28e01029f66246c2d8e03f7df214fab2ebdaf6f9b4`

Inter is distributed under the SIL Open Font License 1.1. The complete license
and copyright notice are preserved at `licenses/inter-OFL.txt`.
