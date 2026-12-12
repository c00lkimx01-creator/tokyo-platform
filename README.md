# 高円寺　17時24分

中央線の高円寺駅を題材に、約108 m の島式ホームを歩くブラウザ用の一人称シーンです。2026年の夕暮れ、最初の列車が真横を通った瞬間、西の空に異変が起こります。光が戻った先は、人類が姿を消した2126年の夏。屋根の抜けたホームに木漏れ日が差し、点字ブロックのそばの水たまりに雲が映ります。

2126年の開始地点から左へ進むと、ツタに覆われた車両が見えます。右側のホームドアが流された場所では、ホームから50 cm 下の水面に睡蓮が浮かんでいます。そこから数歩先で線路を見下ろすと、枕木の間の水草や、レールを横切る魚の群れが見えます。

開始地点で右後ろを見上げると、枝先を通る日光と、4番線の案内板のそばに屋根から垂れたツタが見えます。

## 起動

Node.js 24、デスクトップ版 Chrome、ハードウェアアクセラレーション有効の環境で確認しました。WebGL 2 と、HDR 描画用の `EXT_color_buffer_float`、圧縮テクスチャ用の `EXT_texture_compression_bptc` と `EXT_texture_compression_rgtc` が必要です。日本語の駅名や広告はシステムフォントで描画します。

```powershell
npm ci
npm run dev -- --host 127.0.0.1
```

[現代から始める](http://127.0.0.1:5326/)　／　[100年後から始める](http://127.0.0.1:5326/?year=2126)

依存関係の導入は初回のみです。HDR環境マップ、写真、テクスチャ、両時代の計算済みの間接光を同梱しています。起動後に外部の素材サイトへの接続はありません。

## 操作

| 入力 | 動作 |
| --- | --- |
| 画面をクリックしてマウス移動 | 見回す。Esc でマウスを解放 |
| T または画面下の「100年後へ」「現代に戻る」 | その場で時代を切り替える。途中でもう一度押すと逆方向へ進む |
| 矢印キー | 見回す。マウスを固定できないウインドウではドラッグも利用可能 |
| W / A / S / D | 前後左右に歩く |
| Shift を押しながら移動 | 早歩き |
| C を押している間 | かがむ |
| R | 2026年の開始位置に戻り、列車の接近から演出を再生する |
| M | 消音を切り替える |
| H | 操作ガイドを表示・非表示 |

クリックまたは移動操作で列車と音が動き出します。まずは開始位置で約6秒待ち、列車が通るところを見てください。立ち止まっていると自然に西の空を見上げます。いつでも移動と視点操作で割り込めます。演出には急な明暗の変化、短い画面の揺れ、低い衝撃音があります。

空の異変が収まると、自動で2126年に移ります。演出を待たずに切り替えるには最初から T を押してください。手動で時代を切り替えた後は、R を押すまで自動演出はお休みです。歩いたり、かがんだりしながらでも往復できます。走行音の方向と足音の間隔は、視線の向きと実際に進んだ距離に連動します。廃駅では電車や街の音が消え、葉擦れと鳥の声が聞こえます。

## 実装

- [列車と演出の時間制御](src/transit.ts)で車両とプレイヤーの時間を分け、先頭車と歩行者の位置から発生時刻を決めます。[西の空](src/singularity.ts)の発光円盤、[切符と火の粉](src/lift.ts)、ホームを伝わる停電、レンズの歪みと[合成した劇伴](src/score.ts)がこの時間を共有します。異変中の光は通常時の間接光、直射光、自発光を個別に調整した近似です。

- [駅の構築](src/model.ts)では、屋根や床、点字ブロックの突起、駅設備、ホームドア、軌道、架線、周囲の街を Three.js で組み立てます。印刷物や各種表示は Canvas で生成します。[表面シェーダー](src/materials.ts)で目地の摩耗、塗装の傷、足元の汚れ、金属の粗さを加えています。
- 2126年は同じ駅の[屋根](src/roofDecay.ts)、[設備](src/afterStation.ts)、[軌道と車両](src/afterRails.ts)、[周囲のビル](src/afterCity.ts)の形状を変え、[植物と根](src/overgrowth.ts)や[風に舞う落ち葉](src/windfall.ts)を加えました。[経年変化](src/patina.ts)では面の向きや高さに応じてさび、苔、ひび、湿った地面を描き分けます。
- [植物の表面下散乱](src/foliage.ts)は葉を薄い層とみなしたリアルタイムの近似です。草の先端、ツタの葉脈、水草、睡蓮の葉や花びらで透けやすさを変えています。葉の裏面の間接光と、影を考慮した直射光を使い、視線が太陽に向かうほど前方散乱を強めます。幹や枝にはこの処理を適用しません。
- [水面](src/water.ts)は線路側とホームの水たまりで高さを分け、それぞれの水面で視点を反転して空と駅の映り込みを描きます。線路側では画面内の色と深度から屈折を近似し、レールや砕石の色と接触陰影を同じ位置から取得します。水中を光が進む距離に応じて色を減衰させ、日なたでは[波が集めた光](src/ripples.ts)が水底を照らします。[水草](src/rivergrass.ts)は砕石に根を張り、葉先に向かって大きく揺れます。[魚](src/fish.ts)は群れごとに軌道を変え、個体ごとに異なる速さで尾を振ります。
- ホーム上には深さ約8 mm の水たまりが点在します。[水際の形状](src/waterline.ts)を描画、[植物の配置](src/pond.ts)、[左右の足の着地判定](src/walk.ts)で共有し、水を踏んだときに波紋と飛沫の音を同時に出します。水際からの距離で靴底と飛沫の音のバランスを変え、歩く速さに合わせて水音の大きさと再生速度を調節します。
- [時代の切り替え](src/chronology.ts)は約3.35秒。移行中だけ同じカメラで両時代を描画し、画素ごとの奥行きを使って遠くから手前へ変化を伝えます。両時代で歩行範囲を共有し、ホームドアが壊れた場所でも線路には降りられません。
- [周辺の建物](src/city.ts)は窓と周囲の外壁を一枚の面にまとめています。遠景でのちらつきを抑えるため、[描画](src/optics.ts)では32ビット浮動小数点の深度バッファを使い、`EXT_clip_control` に対応した環境では Reverse-Z を有効にします。
- [間接光の事前計算](scripts/bake.ts)では、静止した駅の形状から BVH を構築し、0.5 m 間隔の 32 × 12 × 224 地点で各384本のレイを追跡します。HDRの天空光、太陽、発光面と最大2回の追加拡散反射を積分し、各地点の6方向の光を半精度で [現代](public/daylight.bin)と[100年後](public/afterlight.bin)に分けて記録します。廃駅では電源が落ち、屋根が抜けた状態で、夏の昼の空と太陽を使って計算します。細かな葉やガラス、魚は間接光の計算から省き、劣化による反射率の変化と水中での光の減衰には平均値を使います。
- [照明](src/illumination.ts)では、描画中に位置と法線に応じて間接光を補間し、直射日光の影と駅構内の反射を合成します。[列車](src/train.ts)は約58秒周期で通過し、車体による直射光の遮蔽を移動に合わせて近似します。列車による間接光の変化は計算していません。
- [描画範囲](src/visibility.ts)は駅の静止メッシュを線路方向に区切り、カメラごとに必要な三角形の範囲を選びます。点字ブロックの突起は画面上の大きさに合わせて側面の分割数を変えます。[反射の描画範囲](src/reflectionBounds.ts)は水際と波紋の最大変位を含めて見積もります。影と反射用の環境マップは範囲を絞る前に計算します。
- [カメラ](src/walk.ts)は歩幅、呼吸、重心移動に合わせて上下左右に揺れます。[描画](src/optics.ts)は線形 HDR で行い、主画面は 4× MSAA、色のバッファは R11G11B10F、水面合成と時代切替で奥行きも保持するバッファは RGBA16F を使います。接触陰影、光の散乱、ハイライトのにじみ、レンズ歪み、動きに応じたブラーと粒子感を加えて通常の画面向けにトーンマッピングします。HDR10 信号の出力には対応していません。[音響](src/audio.ts)は Web Audio API で合成した環境音と、水たまりを歩く実録音を組み合わせています。

現代は夕方、100年後は夏の昼に時刻を固定しています。駅の配置、街並み、掲示内容やダイヤには創作を含みます。歩けるのはホーム上で、階段からの移動、乗降、乗客のシミュレーションは対象外です。

## 圧縮テクスチャ

[原画](texture-sources/)から[変換スクリプト](scripts/textures.py)で [KTX2](public/textures/) を作成しています。再生時には [Zstd の展開](src/ktx.ts)だけを行い、GPU には圧縮ブロックのまま転送します。以下の変換は非可逆です。原画は間接光の再計算にも使い、配信用ビルドには含めません。

| 用途 | GPU 形式 | 収録内容 |
| --- | --- | --- |
| 現代と2126年の空 | BC6H UFLOAT | 2K と 4K の線形 HDR。空は最高解像度のみを参照 |
| 建材、砕石、苔、地表、さび | BC7 sRGB | RGB に色、必要な素材ではアルファに線形の粗さまたは AO |
| 法線 | BC5 UNORM | XY を格納し、Z はシェーダーで復元 |

建材等は原寸から 1×1 までのミップマップを含みます。元の JPEG 18 枚と HDR 2 枚の GPU 上の理論容量は合計 320 MiB、変換後の 15 ファイルは合計 55.3 MiB です。起動時に描く駅名標、広告、汚れ、波などと、広告用の WebP 画像はこの集計に含みません。

再変換時は `ktx` が実行できる環境で KTX-Software 4.4.2、Python、NumPy、Pillow、ispc_texcomp 1.0.1 を使用します。Python の依存パッケージは `python -m pip install --target .cache/texture-tools ispc_texcomp==1.0.1 numpy pillow` でプロジェクト内に導入できます。通常の起動とビルドには変換ツールは不要です。

## 制作・検証コマンド

収録した動画や静止画などはローカルの `previews/` に保存します。このフォルダは Git の管理対象外で、起動やビルドには不要です。

| コマンド | 用途 |
| --- | --- |
| `npm run typecheck` | TypeScript の型検査 |
| `npm run textures` | 原画から KTX2 を再生成し、各ファイルを `ktx validate` で検査 |
| `npm run profile` | デスクトップ版 Chrome で現代と2126年、移行中を含む8視点を 1920×1080 で計測し、静止画と統計を `.cache/profile/` に保存。GPU 時間はタイマーが有効な場合のみ記録 |
| `npm run bake` | Chrome で現代の間接光を再計算。起動時は不要 |
| `npm run bake -- --future` | 100年後の間接光を再計算。共通の建物や光源を変えた場合は両時代を再計算 |
| `npm run build` | 型検査後に Vite で配信用の `dist/` を生成 |
| `npm run preview` | ビルド済みのサイトをローカルのポート4326で確認 |
| `npm run capture` | ビルド後に Chrome で自動演出、時代の切り替え、ポインターロック、歩行、リサイズ、かがみ動作と WebGL エラーを確認。FFmpeg で `previews/` の動画と静止画を更新 |
| `npm run capture -- --century` | 手動で時代を往復し、木漏れ日や水没した線路を眺め、廃列車まで歩く映像を収録 |
| `node scripts/return.mjs` | 2126年の廃列車から現代の中央線へ切り替わる31.5秒の映像を1080p・60fpsで収録。標準では最初のフレームから風景が見える文字なし版を `previews/return.mp4` に出力。`--dates` を付けると[年号](scripts/years.ass)入りの別ファイルを出力 |

`bake`、`capture`、`return.mjs` にはインストール済みの Chrome を使います。動画の書き出しには PATH 上の `ffmpeg` が必要です。`return.mjs` は Chrome の WebCodecs で H.264 をエンコードし、`--dates` 指定時のみ FFmpeg の ass フィルターで年号を重ねます。収録対象はアプリの描画と再生音のみです。

## 参考資料と素材

[高円寺駅からの夕景](https://fujisan3776.jp/ekifuji/5102/51024415.html)、[中央線の駅名標](https://ekimeihyo.kurikomisan.com/jr_east/chuo/koenji.html)、[巣鴨駅の屋根と自販機](https://kaigansansei.sub.jp/jr/sugamo.html)、[ホームドア](https://ycs3120.com/platform-doors/8781/)、[高円寺純情商店街](https://katteni-kouenji.com/junjou-street/) の写真は形状や光の参考にしました。これらの参照写真は同梱していません。

同梱した環境マップと PBR テクスチャは [Poly Haven の CC0 素材](https://polyhaven.com/license) です。

- [Qwantani Sunrise (Pure Sky)](https://polyhaven.com/a/qwantani_sunrise_puresky) — Greg Zaal、Jarod Guest。2K HDR を夕景の太陽高度と色に合わせて使用
- [Kloofendal 48d Partly Cloudy (Pure Sky)](https://polyhaven.com/a/kloofendal_48d_partly_cloudy_puresky) — Greg Zaal、Jarod Guest。4K HDR を2126年の青空、雲、間接光に使用
- [Concrete Floor](https://polyhaven.com/a/concrete_floor) — eye-candy.xyz
- [Concrete Floor Worn 001](https://polyhaven.com/a/concrete_floor_worn_001) — Dimitrios Savva、Rico Cilliers
- [Asphalt 02](https://polyhaven.com/a/asphalt_02) — Rob Tuytel
- [Corrugated Iron](https://polyhaven.com/a/corrugated_iron) — Dimitrios Savva、Jenelle van Heerden
- [Concrete Moss](https://polyhaven.com/a/concrete_moss) — Rob Tuytel。廃駅の床や基礎に付着した苔
- [Rusty Metal 04](https://polyhaven.com/a/rusty_metal_04) — Amal Kumar。塗装が剥がれた金属のさび
- [Forest Floor](https://polyhaven.com/a/forest_floor) — eye-candy.xyz。ホームの端に積もった土と落ち葉
- [Gravel Stones](https://polyhaven.com/a/gravel_stones) — Amal Kumar。[砕石テクスチャの詳細](public/rails/credits.md)

ポスターに使用した Wikimedia Commons の写真2点も CC0 です。[作者と原作の情報](public/station/credits.md)を同梱しています。

[水たまりの足音](public/puddles.wav)は j1987 の録音 [puddlewalk.wav](https://freesound.org/people/j1987/sounds/106395/)（[CC0](https://creativecommons.org/publicdomain/zero/1.0/)）を [SFX Free](https://sfxfree.com/sound/fs-106395-wet-puddle-boot-footsteps) から取得し、9歩分に切り分けました。低域の風切り音や鋭いピークを抑え、1歩あたり0.46秒のモノラル音声に整えています。
