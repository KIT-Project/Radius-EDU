<?php
$groupLabels = [
    'Radius-Student' => 'นักเรียน',
    'Radius-Student-VIP' => 'นักเรียน VIP',
    'Radius-Teacher' => 'ครู',
];
$format = static fn (?int $value): string => $value === null ? '—' : number_format($value);
?>
<!doctype html>
<html lang="th">
<head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <meta http-equiv="refresh" content="30">
    <title>Dashboard Wi-Fi โรงเรียนหนองบัวแดงวิทยา</title>
    <style>
        body { margin: 0; background: #edf1f6; color: #20314a; font: 16px/1.6 system-ui, sans-serif; }
        main { max-width: 68rem; margin: auto; padding: clamp(1rem, 5vw, 4rem); }
        h1 { margin: 0 0 1.5rem; font-size: clamp(1.55rem, 4vw, 2.4rem); }
        h2 { margin: 0 0 1rem; font-size: 1.2rem; }
        .cards { display: grid; grid-template-columns: repeat(auto-fit, minmax(11rem, 1fr)); gap: 1rem; margin: 0 0 1rem; }
        section, .cards div { background: #fff; border: 1px solid #dce4ee; border-radius: .75rem; padding: 1.25rem; }
        .cards div:first-child { border-top: .25rem solid #218565; }
        .cards dd { margin: 0; font-size: 2rem; font-weight: 700; font-variant-numeric: tabular-nums; }
        .groups { margin: 0; }
        .groups div { display: grid; grid-template-columns: minmax(7rem, 1fr) 4fr auto; align-items: center; gap: .75rem; margin: .6rem 0; }
        .groups dd { display: contents; }
        meter { width: 100%; accent-color: #218565; }
        .traffic { margin: 1rem 0 0; }
        .unavailable { color: #8c361b; }
    </style>
</head>
<body>
<main>
    <h1>Dashboard Wi-Fi โรงเรียนหนองบัวแดงวิทยา</h1>
    <dl class="cards">
        <div><dt>เซสชัน Wi-Fi ออนไลน์</dt><dd><?= $format($online) ?></dd></div>
        <div><dt>บัญชีผู้ใช้</dt><dd><?= $format($accounts) ?></dd></div>
        <div><dt>NAS ที่กำหนดไว้</dt><dd><?= $format($nas) ?></dd></div>
        <div><dt>นโยบายผู้ใช้</dt><dd><?= $format($profiles) ?></dd></div>
    </dl>
    <section>
        <h2>เซสชัน Wi-Fi ตามกลุ่ม</h2>
        <?php if ($online === null): ?>
            <p class="unavailable">ข้อมูลเซสชัน Wi-Fi ยังไม่พร้อม ระบบจะลองใหม่อัตโนมัติ</p>
        <?php else: ?>
            <dl class="groups">
                <?php foreach ($groups as $group => $count): ?>
                    <div>
                        <dt><?= h($groupLabels[$group] ?? $group) ?></dt>
                        <dd><meter min="0" max="<?= max(1, $online) ?>" value="<?= $count ?>"></meter><strong><?= $format($count) ?></strong></dd>
                    </div>
                <?php endforeach; ?>
            </dl>
            <p class="traffic">Traffic สะสมของเซสชันออนไลน์ <strong><?= number_format($trafficGb, 2) ?> GB</strong></p>
        <?php endif; ?>
    </section>
</main>
</body>
</html>
