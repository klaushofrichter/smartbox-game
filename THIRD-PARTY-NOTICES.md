# Third-party notices

The Smart Box game itself is under the MIT licence in [LICENSE](LICENSE). It ships with data from the project below.

## SonicMaster

The effect catalogue the game ships (`src/smartbox/catalog/public-catalog.json`, bundled into
`games/smartbox/assets/smartbox.js`) is the public catalogue of the
[Smart Box Editor](https://github.com/klaushofrichter/smartbox-editor), copied unchanged. It takes its effect names,
parameter names, ranges, steps, kinds, option lists and Sync links from the data files of
[SonicMaster](https://github.com/Skyggedans/SonicMaster) (`app/assets/data/effect_library.json` and
`app/assets/data/command_library.json`, commit `931a68f4ee06263e1eb622ee0fccf9f84d2b9751`), and the protocol library
(`src/smartbox/protocol/`) builds on what SonicMaster published about the pedal's messages. SonicMaster is under the
MIT licence:

```
MIT License

Copyright (c) 2026 Andrii Klaptsov

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

Not from SonicMaster, but measured on a pedal by the Smart Box Editor's project (firmware V1.0.5): the parameter
defaults, three effect numbers, two delay effects, the ranges the pedal accepts, the order of the delay menu and the
note values. The names of 21 parameters that SonicMaster does not list, and three Sync links, are the pedal's own
names for them, used with the approval recorded in the editor's `docs/decisions.md` (SB-016).
