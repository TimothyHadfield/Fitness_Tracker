# Strength figure, second version (plan, 2027-01-01)

Page: https://timothyhadfield.github.io/Fitness_Tracker/strength-figure/ (linked from nowhere, made-up numbers).

## Tim's words, 2027-01-01
1. "for the strength figures, I like the design, but I think the muscles are far too exaggerated and everything. I think we should try to stay realistic with it and make the max big, but not ridiculous. Also for the girl, make the limit a lot lower and the default a lot lighter. Maybe also make a with-skin design so that they know what it looks like maybe in real life. Just make the lower end quite lower and the upper end realistic. Also eventually we could even make a fat slider for the user to choose or maybe the cite automatically fit based on weight or last workout or something."
2. "also could you do a lot of work to make sure all the muscles and everything are anatomically correct and everything. I don't want to make it fake in any capacity."
3. "also make sure the lines between muscle groups are clean and maybe even do research into if there's reasonable separation inside muscle groups and we can choose to highlight those sections if we want. Just do a lot of research and try to make the 3D visual look really clean and everything with the details and coloring and whatnot."

Later, not now: the fat slider, or fitting the figure to weight or the last workout.

## Sources
- Muscle borders: BodyParts3D 4.0 (CC BY 4.0), muscles scanned from a real man. It has the real sections: chest 3, deltoid 3, quads 4, trapezius 3, biceps 2, triceps 3. It has no latissimus and no separate rectus abdominis.
- Body sizes: ANSUR II, the US Army survey (4,082 men, 1,986 women), for the low end and the middle. Trained bodies: the studies in the research notes.
- Skin look: MakeHuman base mesh (CC0).

## Sizes
Centimetres round a person of average height (man 175.5, woman 162.6). The low end is somebody slim who never trained; the high end is the top of what drug-free lifters measure, relaxed.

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
- Chest, shoulders and quads have their own number. The rest of the body follows their average until it has numbers of its own.
- The bodies read within about 1 cm on arms and legs. Shoulders, chest and hips read up to 4 cm more, because these figures hold their arms away from the body and the hip line is smoothed.

## Faults measured in version 1
- Quads colour covers sartorius and adductors and is cut off at the top.
- Shoulder colour runs into biceps and triceps.
- The woman's breast is coloured as chest muscle.
- The smallest body is already very muscular.

## Build
1. Muscle areas: seeds checked against the scan, borders snapped to the grooves of the figure, per section, both sexes.
2. Borders drawn per pixel from a mask picture, so they are even and sharp when zoomed.
3. Girths (arm, thigh, chest, shoulder, calf, waist) set to measured values for the low end, the default and the maximum.
4. Skin look beside the muscle look. Plain clothing.
5. Test: areas against the scan, girths against the numbers, then 393 px and laptop.
