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
    socket.on('join-room', (rawData) => {
        console.log('--- SERVER: join-room raw data ---', rawData);
        let data = typeof rawData === 'string' ? JSON.parse(rawData) : rawData;
        const dId = data.driverId || data.userId;
        if (dId) {
            socket.join(`driver_${dId}`);
            console.log(`SUCCESS: Socket ${socket.id} joined room: driver_${dId}`);
        } else {
            console.log('CRITICAL: No driverId found in join-room data!');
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
