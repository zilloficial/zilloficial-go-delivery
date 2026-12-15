import { describe, expect, it } from 'vitest';
import { photoProblem, type PhotoStats } from './photoQuality';

const ok: PhotoStats = {
  width: 1080, height: 1350, brightness: 130, contrast: 55,
  sharpness: 400, faces: 1, faceWidthRatio: 0.45,
};

describe('photoProblem (foto legível do entregador)', () => {
  it('aceita foto clara, nítida, com um rosto visível', () => {
    expect(photoProblem(ok)).toBeNull();
  });
  it('aceita sem FaceDetector quando a qualidade está boa (revisão no admin)', () => {
    expect(photoProblem({ ...ok, faces: null, faceWidthRatio: null })).toBeNull();
  });
  it('recusa foto escura, estourada, borrada e pequena com mensagem clara', () => {
    expect(photoProblem({ ...ok, brightness: 20 })).toMatch(/escura/);
    expect(photoProblem({ ...ok, brightness: 250 })).toMatch(/estourada/);
    expect(photoProblem({ ...ok, sharpness: 10 })).toMatch(/borrada/);
    expect(photoProblem({ ...ok, width: 320, height: 320 })).toMatch(/pequena/);
    expect(photoProblem({ ...ok, contrast: 5 })).toMatch(/contraste/);
  });
  it('recusa sem rosto, com vários rostos e rosto longe demais', () => {
    expect(photoProblem({ ...ok, faces: 0, faceWidthRatio: 0 })).toMatch(/rosto/);
    expect(photoProblem({ ...ok, faces: 2 })).toMatch(/só você/);
    expect(photoProblem({ ...ok, faceWidthRatio: 0.08 })).toMatch(/longe/);
  });
});
