require('dotenv').config();
const express = require('express');
const cors = require('cors');
const http = require('http'); // Required for Socket.io
const { Server } = require('socket.io'); // Socket.io

const pool = require('./config/database');
const userRoutes = require('./routes/userRoutes');
const rideController = require('./controllers/rideController');

const app = express();
const server = http.createServer(app); // Create HTTP server

// Initialize Socket.io
const io = new Server(server, {
    cors: {
        origin: '*',
        methods: ['GET', 'POST']
    }
});

// Middlewares
app.use(cors());
app.use(express.json()); // Body parser to parse JSON payloads

// Mount Routes
app.use('/api/users', userRoutes);

// Basic health check route
app.get('/api/health', (req, res) => {
    res.status(200).json({ status: 'OK', message: 'API is running' });
});

// Socket.io Connection Logic
io.on('connection', (socket) => {
    console.log(`User connected: ${socket.id}`);

    // Drivers join a specific room so we can dispatch to them
    socket.on('join-room', async (data) => {
        console.log('DEBUG: join-room raw data:', data);
        let dId;
        if (typeof data === 'string') {
            try {
                const parsed = JSON.parse(data);
                dId = parsed.driverId || parsed.driver_id;
            } catch (e) {
                console.error('Error parsing join-room data:', e);
            }
        } else if (data) {
            dId = data.driverId || data.driver_id;
        }

        if (dId) {
            socket.join(`driver_${dId}`);
            console.log(`SUCCESS: Socket ${socket.id} joined room: driver_${dId}`);

            try {
                // Update driver status to online and available
                await pool.query(
                    "UPDATE users SET is_online = true, is_available = true WHERE id = $1",
                    [dId]
                );
                console.log(`--- STATUS UPDATE: Driver ${dId} is now Online and Available ---`);

                // Check if the driver is already on an active ride
                const activeRideResult = await pool.query(
                    `SELECT id FROM ride_requests WHERE "assignedDriverId" = $1 AND status = 'accepted'`,
                    [dId]
                );

                if (activeRideResult.rows.length > 0) {
                    const rideId = activeRideResult.rows[0].id;
                    socket.emit('driver-status', {
                        busy: true,
                        message: "You have an ongoing ride",
                        rideId: rideId
                    });
                } else {
                    socket.emit('driver-status', {
                        busy: false,
                        message: "You are available for new rides"
                    });
                }
            } catch (err) {
                console.error('Error checking active ride on join-room:', err);
            }
        }
    });

    // Handle incoming real-time ride matches
    socket.on('request-ride', (data) => {
        console.log('--- SERVER: Received request-ride event ---');
        rideController.handleRequestRide(io, socket, data);
    });
    socket.on('accept-ride', (data) => rideController.handleAcceptRide(io, socket, data));
    socket.on('reject-ride', (data) => rideController.handleRejectRide(io, socket, data));

    socket.on('disconnect', () => {
        console.log(`User disconnected: ${socket.id}`);
    });
});

const PORT = process.env.PORT || 5000;

const startServer = async () => {
    try {
        // Test the database connection
        const res = await pool.query('SELECT NOW()');
        console.log('Database connection has been established successfully. Server time:', res.rows[0].now);

        server.listen(PORT, () => {
            console.log(`Server is running on port ${PORT}`);
        });
    } catch (error) {
        console.error('Unable to connect to the database:', error);
    }
};

startServer();
