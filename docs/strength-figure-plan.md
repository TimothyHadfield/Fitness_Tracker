# Strength figure, third version (plan, 2027-01-01)

Page: https://timothyhadfield.github.io/Fitness_Tracker/strength-figure/ (linked from nowhere, made-up numbers).
The second version is kept as it was at `strength-figure/realistic/` (git tag `strength-figure-realistic`). Nothing links to it and nothing rebuilds it.

## Tim's words about the second version, 2027-01-01 (this version answers them)
1. Keep the realistic version saved, but make the one in use more appealing: the woman's waist a little tighter, and "don't point the nipples on the breast, make them more shapped as if a bra is covering them". Muscles stay anatomically correct; the overall shapes "more attractive and appealing without getting too unrealistic".
2. Changing one slider must not change the rest of the body. The lower end is right, the **upper end should be bigger**.

## What the third version does
- **Each slider moves its own place.** Chest, Shoulders and Quads move only themselves, with a fade of a few centimetres into the skin around; under the man's chest the fade is 8 cm, or the ribs would stand out as a shelf below a small chest. Nothing further than 7 cm from the muscle moves with it (chest: 10 cm); the test checks that. A fourth slider, **Rest**, moves arms, back, waist, seat, hamstrings, calves and neck. It has no colour. Weeks off still counts for all four.
- **Shape, all picks by eye** (`tools/strength-figure/shape.py`): the width of trunk and hips and the depth of stomach and back by height, per sex and end; one smooth rounded breast per side, the same at every slider setting; the man's nipples are smoothed away in all three looks (the Skin look keeps their colour); the ligament cords along the groin and the cut in the body files are closed over. It moves points only: which point belongs to which muscle did not change.
- The painted folds on the breasts and the painted cords at the groin are evened out in the grey picture (`build.py`, `plain`). The woman gets a soft shadow under and between the breasts there, so they read as two.
- The muscle lines of the lower belly, flanks, lower back and seat stay, softer on the woman (`shape.py`, `LINES`). Only a narrow strip along the groin cords and the cut over the hips is plain. `tools/strength-figure/check_lines.py` checks their strength against the second version.
- The skin look is laid over the same new muscle bodies by the same steps as before, with the same clothes.

## Tim's words about the first version, 2027-01-01
1. "for the strength figures, I like the design, but I think the muscles are far too exaggerated and everything. I think we should try to stay realistic with it and make the max big, but not ridiculous. Also for the girl, make the limit a lot lower and the default a lot lighter. Maybe also make a with-skin design so that they know what it looks like maybe in real life. Just make the lower end quite lower and the upper end realistic. Also eventually we could even make a fat slider for the user to choose or maybe the cite automatically fit based on weight or last workout or something."
2. "also could you do a lot of work to make sure all the muscles and everything are anatomically correct and everything. I don't want to make it fake in any capacity."
3. "also make sure the lines between muscle groups are clean and maybe even do research into if there's reasonable separation inside muscle groups and we can choose to highlight those sections if we want. Just do a lot of research and try to make the 3D visual look really clean and everything with the details and coloring and whatnot."

Later, not now: the fat slider, or fitting the figure to weight or the last workout.

## Sources
- Muscle borders: BodyParts3D 4.0 (CC BY 4.0), muscles scanned from a real man. It has the real sections: chest 3, deltoid 3, quads 4, trapezius 3, biceps 2, triceps 3. It has no latissimus and no separate rectus abdominis.
- Body sizes: ANSUR II, the US Army survey (4,082 men, 1,986 women), for the low end and the middle. Trained bodies: the studies in the research notes.
- Skin look: MakeHuman base mesh (CC0).

## Sizes, third version
Centimetres round a person of average height (man 175.5, woman 162.6), as measured on the built bodies. Low: unchanged, except the waist and the hip line. High: bigger, as Tim asked.

| | Arm | Forearm | Shoulders | Chest | Waist | Hips | Thigh | Calf | Neck |
|---|---|---|---|---|---|---|---|---|---|
| Man, low | 28.5 | 25 | 117.5 | 90.5 | 72.5 | 93 | 51.5 | 34 | 37.5 |
| Man, high | 43* | 34* | 143* | **125** | **79** | 108* | **71** | **43.5** | 43* |
| Man, high before | 38.5 | 30.5 | 132 | 110 | 81.5 | 103 | 64.5 | 40.5 | 41 |
| Woman, low | 24.5 | 21.5 | 100 | 81 | 63* | 93 | 48.5 | 32.5 | 30.5 |
| Woman, high | 34* | 26* | 111.5* | 93.5* | 68* | 103.5* | 62* | 39* | 34* |
| Woman, high before | 29.5 | 24 | 105.5 | 90 | 71 | 98 | 56 | 36 | 32.5 |

\* a **pick**. The rest rest on these:
- Man, high: champions from before steroids. Their numbers are self-reported from magazines, mostly pumped or flexed, and nobody can prove they were drug-free. John Grimek, 173 cm: chest 119 to 127, waist 76 to 79, flexed arm 44.5 to 49.5, thigh 64 to 74, calf 43 to 51 (https://fitnessvolt.com/john-carroll-grimek/, https://www.greatestphysiques.com/?p=3629). Steve Reeves, 185 cm, 1947: arm and calf 47, chest 132, waist 74, thigh 66 (fitnessvolt.com). The figure's arm was 45 for a day; 43 relaxed is a pick, a little under Grimek's flexed arm and still above the 38.5 measured on drug-tested lifters. Forearm, chest and thigh were checked against it by eye and kept.
- Woman, high: picks, about a tenth above the figures below and clearly lighter than the man at every spot. Anchors: top-level female footballers, 85th percentile: thigh 56, calf 38, relaxed arm 27, waist 71.5, hips 98 (https://pmc.ncbi.nlm.nih.gov/articles/PMC10975034), and the physique athletes under "second version".
- Woman's waist: a pick, 3.5 cm under the second version at both ends, because Tim asked for a little tighter.
- Man's low waist: 3 cm under the second version, from the flatter stomach and the clearer V. A pick.

## Sizes, second version (strength-figure/realistic/)
The low end is somebody slim who never trained; the high end is the top of what studies measured on drug-free lifters, relaxed.

| | Arm | Forearm | Shoulders | Chest | Waist | Hips | Thigh | Calf | Neck |
|---|---|---|---|---|---|---|---|---|---|
| Man, low | 28.5 | 25 | 114 | 90 | 76 | 90 | 51.5 | 34 | 35.5 |
| Man, high | 38.5 | 30.5 | 130 | 110 | 82 | 99 | 64.5 | 40.5 | 41 |
| Woman, low | 24.5 | 21.5 | 97 | 81 | 67 | 90 | 48.5 | 32.5 | 30.5 |
| Woman, high | 29.5 | 24 | 104 | 90 | 71 | 95 | 56 | 36 | 32.5 |

- Arm and thigh, high: drug-tested European-level physique athletes, 6 or 7 per group (Hulmi 2025, https://doi.org/10.1055/a-2597-1900): men arm 38.5, thigh 62.8 to 66.6; women arm 29.3 to 30.2, thigh 56 to 57.9.
- Chest, high, man: drug-tested powerlifters 109.6 (https://pmc.ncbi.nlm.nih.gov/articles/PMC7745913).
- Forearm and calf, high, man: Brazilian bodybuilders 32.7 and 40.4 to 41, drug status not stated, so the forearm was set lower (https://jssm.org/volume18/iss4/cap/jssm-18-772.pdf).
- Low end: a little under the average of non-athletes aged 24 to 25: men arm 30.8, thigh 54.8, calf 37, waist 79.7; women 27.1, 52.9, 35.6, 70.6 (https://www.mdpi.com/2075-4663/12/3/69).
- **Picks, no lifter was measured:** shoulders (anchor: US Army averages 118 and 103, https://tools.openlab.psu.edu/publicData/ANSURII-TR15-007.pdf), the woman's chest, calf and forearm, hips, neck.
- Which percentile gets which size is a pick too: 5th = low, 99th = high, along the bell curve. The sliders start at 50 (size 41%).
- Chest, shoulders and quads have their own number. In this version the rest of the body followed their average.
- The bodies read within about 1 cm on arms and legs. Shoulders, chest and hips read up to 4 cm more, because these figures hold their arms away from the body and the hip line is smoothed.

## Faults measured in version 1
- Quads colour covers sartorius and adductors and is cut off at the top.
- Shoulder colour runs into biceps and triceps.
- The woman's breast is coloured as chest muscle.
- The smallest body is already very muscular.

## How to rebuild
1. `python tools/strength-figure/build.py <scratch folder>`: muscle bodies and pictures, about 1 to 2 minutes each.
2. `python tools/strength-figure/skin.py <MakeHuman files>`: the skin look, from the muscle bodies. The MakeHuman files (CC0, its official GitHub) are not in the repo: `mh/base.obj`, `mh/weights.json`, the `.target` files and `assets/` that skin.py names.
3. `node tools/strength-figure/bundle.mjs <folder with node_modules/three and esbuild>`: figure.js and the `?v=` numbers. Built with three 0.188.

## Build, second version
1. Muscle areas: seeds checked against the scan, borders snapped to the grooves of the figure, per section, both sexes.
2. Borders drawn per pixel from a mask picture, so they are even and sharp when zoomed.
3. Girths (arm, thigh, chest, shoulder, calf, waist) set to measured values for the low end, the default and the maximum.
4. Skin look beside the muscle look. Plain clothing.
5. Test: areas against the scan, girths against the numbers, then 393 px and laptop.
