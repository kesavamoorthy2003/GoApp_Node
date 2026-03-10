const io = require('socket.io-client');

const socket = io('http://localhost:5000');

socket.on('connect', () => {
    console.log('Connected to server with ID:', socket.id);

    // Simulate rider requesting a ride
    socket.emit('join-room', { role: 'rider', riderId: 1 });

    console.log('Requesting ride...');
    socket.emit('request-ride', {
        riderId: 1,
        pickup_lat: 12.9716, // dummy coordinates
        pickup_lng: 77.5946,
        drop_lat: 12.9352,
        drop_lng: 77.6245
    });
});

socket.on('ride-status', (data) => {
    console.log('Rider Status Update:', data);
});

socket.on('ride-error', (data) => {
    console.error('Rider Error:', data);
});

socket.on('ride-accepted', (data) => {
    console.log('Ride Accepted! Details:', data);
    process.exit(0);
});

socket.on('disconnect', () => {
    console.log('Disconnected from server');
});
