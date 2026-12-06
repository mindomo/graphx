import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync, mkdirSync, utimesSync } from 'fs';
import { tmpdir } from 'os';
import * as path from 'path';
import { AvatarFolder, avatarFileStem, defaultAvatarDir, MAX_AVATAR_BYTES } from '../avatar-folder';

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

describe('defaultAvatarDir', () => {
  it('follows git: $XDG_CONFIG_HOME/git/avatars, else ~/.config/git/avatars', () => {
    expect(defaultAvatarDir({}, '/home/ann')).toBe(path.join('/home/ann', '.config', 'git', 'avatars'));
    expect(defaultAvatarDir({ XDG_CONFIG_HOME: '/xdg' }, '/home/ann')).toBe(path.join('/xdg', 'git', 'avatars'));
    expect(defaultAvatarDir({ XDG_CONFIG_HOME: '  ' }, '/home/ann')).toBe(path.join('/home/ann', '.config', 'git', 'avatars'));
  });
});

describe('avatarFileStem', () => {
  it('lowercases and trims an email', () => {
    expect(avatarFileStem('  Ann.Lee@Example.COM ')).toBe('ann.lee@example.com');
  });

  it('refuses anything that is not a plain email file name', () => {
    for (const bad of ['', 'no-at-sign', '../../etc/passwd@x', 'a/b@x.com', 'a\\b@x.com', 'a..b@x.com', 'a\u0000@x.com', `${'a'.repeat(250)}@x.com`]) {
      expect(avatarFileStem(bad), bad).toBeNull();
    }
  });
});

describe('AvatarFolder', () => {
  let dir: string;
  let clock: number;
  let folder: AvatarFolder;

  beforeEach(() => {
    dir = mkdtempSync(path.join(tmpdir(), 'ggn-avatars-'));
    clock = 1_000_000;
    folder = new AvatarFolder(dir, () => clock);
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  // Lets the next lookup see files written after the last listing.
  const later = () => { clock += 5000; };

  it('returns the picture for an email as a data URI, matching case-insensitively', async () => {
    writeFileSync(path.join(dir, 'Ann@Example.com.PNG'), PNG);
    expect(await folder.get('ann@example.com')).toBe(`data:image/png;base64,${PNG.toString('base64')}`);
    expect(await folder.get('ANN@EXAMPLE.COM')).not.toBeNull();
  });

  it('serves each image type with its MIME type, keyed by the whole email', async () => {
    writeFileSync(path.join(dir, 'a@x.com.jpeg'), 'j');
    writeFileSync(path.join(dir, 'b@x.com.svg'), '<svg/>');
    writeFileSync(path.join(dir, 'c@x.com.webp'), 'w');
    writeFileSync(path.join(dir, 'd@x.com.gif'), 'g');
    expect(await folder.get('a@x.com')).toMatch(/^data:image\/jpeg;base64,/);
    expect(await folder.get('b@x.com')).toMatch(/^data:image\/svg\+xml;base64,/);
    expect(await folder.get('c@x.com')).toMatch(/^data:image\/webp;base64,/);
    expect(await folder.get('d@x.com')).toMatch(/^data:image\/gif;base64,/);
    expect(await folder.get('a@x')).toBeNull();
  });

  it('prefers png over other types when several exist for one email', async () => {
    writeFileSync(path.join(dir, 'a@x.com.jpg'), 'jpg');
    writeFileSync(path.join(dir, 'a@x.com.png'), PNG);
    expect(await folder.get('a@x.com')).toMatch(/^data:image\/png;/);
  });

  it('returns null without a folder, a matching file, or a usable email', async () => {
    expect(await new AvatarFolder(path.join(dir, 'missing')).get('a@x.com')).toBeNull();
    writeFileSync(path.join(dir, 'a@x.com.txt'), 'not an image');
    mkdirSync(path.join(dir, 'b@x.com.png')); // a folder, not a file
    expect(await folder.get('a@x.com')).toBeNull();
    expect(await folder.get('b@x.com')).toBeNull();
    expect(await folder.get('../a@x.com')).toBeNull();
  });

  it('never reads outside the folder, whatever the email says', async () => {
    const outside = path.join(dir, '..', `${path.basename(dir)}-outside@x.com.png`);
    writeFileSync(outside, PNG);
    try {
      expect(await folder.get(`../${path.basename(outside, '.png')}`)).toBeNull();
    } finally {
      rmSync(outside, { force: true });
    }
  });

  it('ignores empty and oversized files', async () => {
    writeFileSync(path.join(dir, 'empty@x.com.png'), '');
    writeFileSync(path.join(dir, 'big@x.com.png'), Buffer.alloc(MAX_AVATAR_BYTES + 1));
    expect(await folder.get('empty@x.com')).toBeNull();
    expect(await folder.get('big@x.com')).toBeNull();
  });

  it('picks up added and replaced pictures once the listing is stale', async () => {
    expect(await folder.get('a@x.com')).toBeNull();
    writeFileSync(path.join(dir, 'a@x.com.png'), PNG);
    later();
    const first = await folder.get('a@x.com');
    expect(first).not.toBeNull();

    writeFileSync(path.join(dir, 'a@x.com.png'), Buffer.concat([PNG, Buffer.from([1])]));
    utimesSync(path.join(dir, 'a@x.com.png'), new Date(), new Date(Date.now() + 10_000));
    later();
    const second = await folder.get('a@x.com');
    expect(second).not.toBe(first);
  });

  it('signature changes when a picture is added, replaced or removed', async () => {
    const empty = await folder.signature();
    writeFileSync(path.join(dir, 'a@x.com.png'), PNG);
    const added = await folder.signature();
    expect(added).not.toBe(empty);
    expect(await folder.signature()).toBe(added); // stable while nothing changes

    writeFileSync(path.join(dir, 'a@x.com.png'), Buffer.concat([PNG, PNG]));
    const replaced = await folder.signature();
    expect(replaced).not.toBe(added);

    rmSync(path.join(dir, 'a@x.com.png'));
    expect(await folder.signature()).toBe(empty);
  });
});
