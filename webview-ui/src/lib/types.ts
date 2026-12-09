// The data the extension host sends is typed once, in shared/model.
export type * from '@shared/model/git';
export type * from '@shared/model/graph';

/** Line style used when drawing the commit graph (mirrors `gitGraphPlus.graphStyle`). */
export type GraphStyle = 'rounded' | 'angular';
