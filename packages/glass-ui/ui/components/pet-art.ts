import sprite from '../../../../docs/assets/lob-sprite.png';
import star from '../../../../docs/assets/star.png';
import { html } from '../html.js';

export const PetArt = () =>
  html`<span class="pet-art" aria-hidden="true"><div class="sprite" style=${{ backgroundImage: `url(${sprite})` }}></div><img class="star" src=${star} alt="" /></span>`;
