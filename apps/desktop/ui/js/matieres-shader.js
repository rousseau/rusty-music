// Les matières de « Dedans », en GLSL (25 déc. 2026) : ce qui fait d'un même
// jardin un cyanotype, une encre, une manière noire, une risographie ou une
// aquarelle. Tout passe par la matière, plantes comprises : rien n'est posé
// par-dessus un fond.
//
// Entrées : `scene`, trois encres sur du noir (rouge : le corps des plantes ;
// vert et bleu : les deux couleurs de fleurs) ; `flou`, la même, floue, pour
// les bavures et les lueurs ; `crayon`, l'esquisse au trait. `tete` : la tête
// de lecture ; `front` : jusqu'où l'image est venue (les deux diffèrent quand
// on réentend un passage) ; `vif` : la couleur de la fleur qui revient (0 ou
// 1, -1 si aucune).

const ENTETE = `precision highp float;
uniform sampler2D scene, flou, crayon;
uniform vec2 taille;
uniform float temps, tete, front, volume, echelle, vif;

float hasard(vec2 p) { p = fract(p * vec2(123.34, 456.21)); p += dot(p, p + 45.32); return fract(p.x * p.y); }
float bruit(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  f = f * f * (3. - 2. * f);
  return mix(mix(hasard(i), hasard(i + vec2(1, 0)), f.x), mix(hasard(i + vec2(0, 1)), hasard(i + vec2(1, 1)), f.x), f.y);
}
float nuage(vec2 p) {
  float a = .5, s = 0.;
  for (int i = 0; i < 5; i++) { s += a * bruit(p); p = mat2(1.6, 1.2, -1.2, 1.6) * p + 7.3; a *= .5; }
  return s;
}
float papier(vec2 q) { return nuage(q * .045) * .35 + bruit(q * .55) * .25 + bruit(q * vec2(.12, .9)) * .2 + bruit(q * vec2(.9, .12)) * .2; }
vec3 net(vec2 u) { return texture2D(scene, u).rgb; }
vec3 doux(vec2 u) { return texture2D(flou, u).rgb; }
float crete(vec2 p, float y, float relief, float f) { return p.y - (y - relief * nuage(vec2(p.x * f, relief * 50.))); }
float trame(vec2 q, float angle, float pas) {
  float c = cos(angle), s = sin(angle);
  return length(fract(mat2(c, -s, s, c) * q / pas) - .5) * 1.35;
}
float laVive(vec3 s) { return vif < -.5 ? 0. : vif < .5 ? s.g : s.b; }
float montee() { return sin(3.1416 * tete); }

void main() {
  vec2 u = gl_FragCoord.xy / taille;
  u.y = 1. - u.y;
  float large = taille.x / taille.y;
  vec2 q = u * taille / echelle;      // en pixels de la page
  vec2 p = vec2(u.x * large, u.y);    // en hauteurs de la vue
  float g = papier(q), x = tete * large, xf = front * large;
  vec3 c;
`;

const FIN = `
  c += (hasard(q + fract(temps)) - .5) * GRAIN;
  gl_FragColor = vec4(c, 1.);
}`;

const CORPS = {
  // Le développement : à gauche du front, le papier a viré au bleu.
  cyanotype: `
  vec3 s = net(u), f = doux(u);
  float empreinte = clamp(clamp(s.r * .86 + s.g * .7 + s.b * .7, 0., 1.) * (.74 + .26 * g) + (f.r * .5 + (f.g + f.b) * .45) * .2, 0., 1.);
  float brosse = nuage(vec2(p.x * 2.2, p.y * 26.)) * .6 + nuage(p * 4.) * .4;
  vec3 bleu = mix(vec3(.028, .115, .275), vec3(.085, .27, .5), smoothstep(.25, .8, brosse * .75 + g * .3)) * (.86 + .24 * nuage(p * 1.7 + 3.));
  vec3 feuille = vec3(.93, .94, .9) * (.93 + .1 * g);
  vec3 vire = mix(bleu, feuille, pow(empreinte, .82));
  vire = mix(vire, mix(vec3(.97, .86, .55), vec3(.98, .79, .6), step(.5, vif)) * (.9 + .14 * g), laVive(s) * .5);
  vec3 cru = mix(mix(vec3(.74, .75, .58), vec3(.82, .82, .68), g) * (.86 + .24 * brosse), vec3(.93, .93, .83), empreinte * .6);
  float vague = (nuage(vec2(p.y * 3.2, temps * .03)) - .5) * .16 + (nuage(p * 11.) - .5) * .05;
  float ecart = p.x - xf + vague;
  c = mix(cru, vire, smoothstep(.035, -.05, ecart));
  c = mix(c, vec3(.36, .52, .55), exp(-ecart * ecart / .0009) * .4);
  // Le bord de l'émulsion, passée au pinceau.
  float bord = min(min(p.x, large - p.x), min(p.y, 1. - p.y)) - .022 - .03 * (nuage(p * 6.) - .35) - .012 * nuage(p * 30.);
  c = mix(feuille * 1.02, c, smoothstep(0., .006, bord));`,

  // Du noir, un lavis, et le blanc du papier laissé pour la lune.
  encre: `
  vec2 bave = (vec2(nuage(p * 38.), nuage(p * 38. + 9.)) - .5) * .0055;
  vec3 s = net(u + bave), f = doux(u + bave * 3.);
  vec3 feuille = vec3(.925, .888, .812) * (.955 + .075 * g) - smoothstep(.8, .9, bruit(q * vec2(.03, .3) + nuage(q * .02) * 9.)) * .014;
  vec2 versLune = p - vec2(large * .675, .3);
  float lune = length(versLune) + (nuage(p * 7.) - .5) * .008;
  float lavis = smoothstep(.62, .06, length(versLune * vec2(.62, 1.25))) * (.35 + .75 * nuage(p * 2.3 + temps * .006)) * .34 * smoothstep(.088, .094, lune);
  for (int i = 0; i < 3; i++) {
    float n = float(i), y = crete(p + vec2(n * 3.7, 0.), .62 + n * .085, .34 - n * .06, 1.25 + n * .7);
    lavis += smoothstep(-.002, .012, y + (nuage(p * 30.) - .5) * .012) * exp(-max(y, 0.) * (8.5 - n * 1.3)) * (.16 + n * .09) * (.7 + .6 * nuage(p * vec2(3., 9.) + n));
  }
  c = mix(feuille, vec3(.2, .21, .25), clamp(lavis, 0., .8));
  float sec = smoothstep(.2, .62, bruit(q * vec2(.5, .09)) * .6 + g * .6); // le pinceau qui s'assèche
  c = mix(c, vec3(.12, .115, .13), f.r * (.35 + .6 * nuage(p * 14.)) * .3);
  c = mix(c, vec3(.075, .07, .085), s.r * mix(.72, .97, sec));
  c = mix(c, vec3(.80, .27, .17), clamp(f.g * .34 + s.g * (.5 + .3 * g) + max(s.g - f.g, 0.) * .22, 0., .94));
  c = mix(c, vec3(.17, .22, .38), clamp(f.b * .3 + s.b * (.46 + .3 * g) + max(s.b - f.b, 0.) * .26, 0., .94));`,

  // Tout est noir, et la tête de lecture porte la lanterne.
  noire: `
  vec3 s = net(u), f = doux(u);
  float berceau = bruit(q * vec2(.9, .22)) * .5 + bruit(q * vec2(.22, .9)) * .5; // le grain de la plaque bercée
  vec2 versLanterne = p - vec2(x, .46 - .12 * montee() + .012 * sin(temps * .9));
  float d = length(versLanterne * vec2(1., .92));
  float lueur = 1.5 * exp(-d * d / (.05 + .08 * volume)) * (.93 + .07 * bruit(vec2(temps * 2.2, 3.))) + .3 * exp(-d * 3.);
  float jour = lueur * 1.2 + smoothstep(.12, -.1, p.x - xf) * .07 + .022;
  vec3 fleurs = vec3(.86, .36, .25) * s.g + vec3(.93, .76, .42) * s.b;
  vec3 lum = vec3(.98, .86, .66) * s.r * .55 * jour + fleurs * jour * 1.05 + fleurs * laVive(s) * (.34 + .4 * volume);
  float braise = laVive(f);
  lum += vec3(.95, .62, .33) * braise * braise * .3 * step(p.x, xf + .3);
  lum += vec3(1., .72, .4) * .26 * exp(-d * 4.2) * (.7 + .6 * nuage(p * 2.6 + temps * .02));
  float fumee = nuage(p * vec2(1.6, 3.) + vec2(temps * .012, 0.));
  lum += vec3(.5, .4, .3) * fumee * fumee * .12 * (lueur + .12);
  c = vec3(.034, .028, .028) * (.7 + .7 * berceau) + lum * (.62 + .62 * berceau);
  c = mix(c, vec3(1., .93, .74), smoothstep(.03, .0, length(versLanterne * vec2(1.5, .8))));
  c = 1. - exp(-(c + vec3(1., .62, .28) * .5 * exp(-d * 26.)) * 1.75);
  c *= 1. - .35 * pow(length(u - .5) * 1.25, 3.);`,

  // Quatre passages d'encre, tramés et mal calés.
  riso: `
  vec2 px = echelle / taille;
  float bleu = net(u + vec2(1.2, -.6) * px).r, rose = clamp(net(u + vec2(-2.6, 1.8) * px).g * 1.5, 0., 1.), jaune = clamp(net(u + vec2(2.8, 2.4) * px).b * 1.5, 0., 1.);
  float d = length(p - vec2(x, .44 - .13 * montee())), soleil = smoothstep(.232 + .02 * volume, .229 + .02 * volume, d);
  float ciel = step(trame(q, .26, 5.), clamp(1.05 - u.y * 1.45, 0., 1.) * .59);
  float couchant = step(trame(q, 1.3, 5.), clamp((.232 - d) * 1.2 + (p.y - .42) * 2.6, 0., 1.) * soleil);
  float loin = step(0., crete(p + vec2(1., 0.), .76, .3, 1.1)), pres = step(0., crete(p + vec2(7., 0.), .9, .26, 1.5));
  float collines = step(trame(q, .78, 4.6), loin * .42 * (1. - pres) + pres * .72);
  float usure = .86 + .14 * step(.13, hasard(floor(q * 1.1))) - .1 * nuage(p * 5.);
  c = vec3(.955, .925, .855) * (.975 + .04 * g);
  c *= mix(vec3(1), vec3(.55, .83, .84), ciel * (1. - soleil) * .85);
  c *= mix(vec3(1), vec3(1., .79, .16), max(soleil * (1. - rose), jaune) * usure);
  c *= mix(vec3(1), vec3(1., .33, .39), max(couchant * (1. - jaune), rose) * usure);
  c *= mix(vec3(1), vec3(.55, .66, .86), collines * (1. - max(rose, jaune)) * usure);
  c *= mix(vec3(1), vec3(.12, .24, .56), clamp(bleu * 1.25, 0., 1.) * usure);`,

  // Le crayon a tout esquissé ; l'eau vient avec la musique.
  aquarelle: `
  vec2 bave = (vec2(nuage(p * 22.), nuage(p * 22. + 5.)) - .5) * .008;
  vec3 s = net(u + bave), f = doux(u + bave * 2.5);
  float pigment = bruit(q * .8) * .5 + bruit(q * .33) * .5;
  float ecart = p.x - xf + (nuage(p * 3. + 2.) - .5) * .3, venu = smoothstep(.06, -.16, ecart);
  float a = nuage(p * 1.5 + vec2(temps * .004, 0.)), b = nuage(p * 2.1 + 8.);
  vec3 ciel = mix(vec3(.93, .66, .55), vec3(.58, .6, .82), smoothstep(.3, .65, a + .25 - u.y * .35));
  ciel = mix(ciel, vec3(.96, .8, .5), smoothstep(.45, .75, b) * .6 * smoothstep(.2, .8, u.y));
  float charge = smoothstep(.98, .2, u.y + (b - .5) * .5) * smoothstep(0., .16, u.y + a * .2 - .06) * (.35 + .75 * a);
  charge += smoothstep(.06, 0., abs(fract(a * 3.2) - .5)) * .09; // l'auréole de l'eau qui sèche
  vec3 lavis = mix(vec3(1), ciel, clamp(charge * .85, 0., 1.));
  lavis *= mix(vec3(1), mix(vec3(.62, .72, .5), vec3(.42, .58, .56), b), smoothstep(.72, .96, u.y + (a - .5) * .16) * .62);
  float d = length(p - vec2(x, .42 - .13 * montee())) + (a - .5) * .02;
  lavis = mix(lavis, mix(vec3(1., .95, .82), lavis, .25), smoothstep(.1, .055, d));
  lavis *= mix(vec3(1), vec3(.98, .78, .55), smoothstep(.3, .08, d) * .45);
  c = vec3(.972, .957, .925) * (.96 + .06 * pigment) * mix(vec3(1), lavis, venu * .95);
  vec3 vert = mix(vec3(.36, .5, .3), vec3(.2, .42, .45), smoothstep(.35, .65, nuage(p * 6.)));
  vec3 carmin = mix(vec3(.83, .16, .33), vec3(.95, .42, .27), smoothstep(.35, .7, nuage(p * 9. + 3.)));
  vec3 outremer = mix(vec3(.36, .26, .68), vec3(.2, .42, .78), smoothstep(.35, .7, nuage(p * 9. + 6.)));
  vec3 lisere = max(s - f, 0.) * .3; // le pigment s'amasse au bord
  c *= mix(vec3(1), vert, clamp(s.r * (.5 + .3 * pigment) + lisere.r, 0., .95));
  c *= mix(vec3(1), carmin, clamp(s.g * (.45 + .35 * pigment) + lisere.g + f.g * .22, 0., .97));
  c *= mix(vec3(1), outremer, clamp(s.b * (.45 + .35 * pigment) + lisere.b + f.b * .22, 0., .97));
  c = mix(c, vec3(.36, .34, .36), texture2D(crayon, u).r * (.34 + .5 * step(.42, pigment)) * mix(.62, .2, venu));`,
};

const fragment = (id) => ENTETE + CORPS[id] + FIN.replace("GRAIN", id === "noire" ? ".022" : ".012");
const SOMMET = "attribute vec2 a; void main() { gl_Position = vec4(a, 0., 1.); }";

export { SOMMET, fragment };
