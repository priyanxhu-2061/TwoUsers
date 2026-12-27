<?php
// A tiny notes API. BUGS=1 plants one mistake that status codes hide: changing someone
// else's note answers 403, but the change has already been saved.
$file = fopen(__DIR__ . '/data.json', 'c+');
flock($file, LOCK_EX);
$db = json_decode(stream_get_contents($file), true) ?: ['next' => 1, 'users' => [], 'notes' => []];
function send($status, $body = null) {
    global $file, $db;
    ftruncate($file, 0); rewind($file); fwrite($file, json_encode($db)); fflush($file); flock($file, LOCK_UN);
    http_response_code($status); header('Content-Type: application/json');
    if ($body !== null) echo json_encode($body);
    exit;
}
$bugs = getenv('BUGS') === '1';
$in = json_decode(file_get_contents('php://input'), true) ?: [];
$parts = explode('/', parse_url($_SERVER['REQUEST_URI'], PHP_URL_PATH));
$id = $parts[2] ?? null;
$route = $_SERVER['REQUEST_METHOD'] . ' /' . $parts[1] . ($id === null ? '' : '/{id}');
if ($route === 'POST /signup') {
    $token = bin2hex(random_bytes(8));
    $user = ['id' => $db['next']++, 'email' => $in['email'], 'admin' => str_starts_with($in['email'], 'admin')];
    $db['users'][$token] = $user;
    send(201, ['token' => $token, 'id' => $user['id']]);
}
$me = $db['users'][str_replace('Bearer ', '', $_SERVER['HTTP_AUTHORIZATION'] ?? '')] ?? null;
if (!$me) send(401, []);
$note = $id === null ? null : ($db['notes'][$id] ?? null);
$mine = $note && $note['owner'] === $me['id'];
switch ($route) {
    case 'GET /me': send(200, $me);
    case 'GET /notes': send(200, array_values(array_filter($db['notes'], fn($n) => $n['owner'] === $me['id'])));
    case 'POST /notes':
        $note = ['id' => $db['next']++, 'owner' => $me['id'], 'text' => $in['text']];
        $db['notes'][$note['id']] = $note;
        send(201, $note);
    case 'GET /notes/{id}': $mine || ($note && $me['admin']) ? send(200, $note) : send(404, []);
    case 'PUT /notes/{id}':
        if ($note && ($mine || $bugs)) $db['notes'][$id]['text'] = $in['text'];
        $mine ? send(200, $db['notes'][$id]) : send(403, []);
    case 'DELETE /notes/{id}':
        if (!$mine && !($note && $me['admin'])) send(404, []);
        unset($db['notes'][$id]);
        send(204);
}
send(404, []);
