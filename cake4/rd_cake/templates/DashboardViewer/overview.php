<!doctype html>
<html lang="th">
<head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <title>Dashboard Wi-Fi โรงเรียนหนองบัวแดงวิทยา</title>
    <link rel="stylesheet" href="/resources/css/lib/font-awesome.min.css">
    <link rel="stylesheet" href="/resources/css/school-admin.css?v=8">
    <script defer src="/resources/school-admin.js?v=50"></script>
    <style>
        body { margin: 0; background: #f0f2f7; font: 14px system-ui, sans-serif; }
        .dashboard-viewer-toolbar { display: flex; justify-content: space-between; align-items: center; min-height: 44px; padding: 0 16px; background: #eaf0f6; color: #506278; }
        .dashboard-viewer-toolbar form { margin: 0; }
        .dashboard-viewer-toolbar button { cursor: pointer; font: inherit; color: #25344a; border: 1px solid #d8e1eb; border-radius: .35rem; padding: .4rem .75rem; background: #fff; }
        #school-dashboard-viewer { box-sizing: border-box; }
    </style>
</head>
<body>
    <header class="dashboard-viewer-toolbar">
        <strong>Dashboard</strong>
        <form action="/cake4/rd_cake/dashboard-viewer/logout" method="post"><button type="submit">ออกจากระบบ</button></form>
    </header>
    <main class="school-dashboard" id="school-dashboard-viewer">กำลังโหลด Dashboard…</main>
</body>
</html>
