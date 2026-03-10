const pool = require('../config/database');

// Helper to calculate distance in km using Haversine formula
const calculateDistance = (lat1, lon1, lat2, lon2) => {
    const R = 6371; // Radius of the Earth in km
    const dLat = (lat2 - lat1) * (Math.PI / 180);
    const dLon = (lon2 - lon1) * (Math.PI / 180);
    const a =
        Math.sin(dLat / 2) * Math.sin(dLat / 2) +
        Math.cos(lat1 * (Math.PI / 180)) *
        Math.cos(lat2 * (Math.PI / 180)) *
        Math.sin(dLon / 2) * Math.sin(dLon / 2);
    const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
    return R * c; // Distance in km
};

// Store active timeouts to clear them when a driver accepts/rejects
const rideTimeouts = {};

const RIDE_REQUEST_TIMEOUT = 30000; // 30 seconds
const SEARCH_RADIUS_KM = 5;

// Notify the next driver in the sequence
const notifyNextDriver = async (io, rideId) => {
    try {
        const rideParamsResult = await pool.query('SELECT * FROM ride_requests WHERE id = $1', [rideId]);
        if (rideParamsResult.rows.length === 0) return;
        const rideParams = rideParamsResult.rows[0];

        if (rideParams.status !== 'pending') return;

        let { driver_sequence, assignedDriverId, status_logs } = rideParams;

        // Postgres JSONB parsing might differ if it comes as object or string sometimes, we just use it safely
        if (typeof driver_sequence === 'string') {
            driver_sequence = JSON.parse(driver_sequence);
        }

        if (!driver_sequence || driver_sequence.length === 0) {
            // No more drivers available
            await pool.query("UPDATE ride_requests SET status = 'rejected' WHERE id = $1", [rideId]);
            return;
        }

        // Pop the first driver from the sequence
        const nextDriver = driver_sequence.shift();

        // Update the ride request
        await pool.query(
            'UPDATE ride_requests SET "assignedDriverId" = $1, driver_sequence = $2::jsonb WHERE id = $3',
            [nextDriver.driverId, JSON.stringify(driver_sequence), rideId]
        );

        console.log('Emitting ride-offer to:', `driver_${nextDriver.driverId}`);
        console.log('EMITTING NOW to room:', `driver_${nextDriver.driverId}`);
        // Notify the new driver
        io.to(`driver_${nextDriver.driverId}`).emit('ride-offer', {
            rideId: rideParams.id, // now corresponds to the row id
            pickup: { lat: rideParams.pickup_lat, lng: rideParams.pickup_lng },
            drop: { lat: rideParams.drop_lat, lng: rideParams.drop_lng },
            riderId: rideParams.riderId,
        });

        // Set the 30-second timeout
        rideTimeouts[rideId] = setTimeout(async () => {
            console.log(`Driver ${nextDriver.driverId} timed out. Contacting next.`);
            try {
                const refreshedRideResult = await pool.query('SELECT * FROM ride_requests WHERE id = $1', [rideId]);
                if (refreshedRideResult.rows.length > 0) {
                    const refreshedRide = refreshedRideResult.rows[0];
                    let currentLogs = refreshedRide.status_logs || [];
                    if (typeof currentLogs === 'string') currentLogs = JSON.parse(currentLogs);

                    currentLogs.push({
                        driverId: nextDriver.driverId,
                        status: 'timeout',
                        time: new Date()
                    });

                    await pool.query('UPDATE ride_requests SET status_logs = $1::jsonb WHERE id = $2', [JSON.stringify(currentLogs), rideId]);
                }

                // Move to next driver
                notifyNextDriver(io, rideId);
            } catch (err) {
                console.error("Error in timeout handler:", err);
            }
        }, RIDE_REQUEST_TIMEOUT);

    } catch (error) {
        console.error("Error notifying next driver:", error);
    }
};

const handleRequestRide = async (io, socket, data) => {
    console.log('--- CONTROLLER: handleRequestRide started ---');
    console.log('DEBUG: Full Data received from Postman:', data);

    const requestData = typeof data === 'string' ? JSON.parse(data) : data;
    const { riderId, drop_lat, drop_lng } = requestData;

    const pLat = Number(requestData.pickup_lat || requestData.pickupLat);
    const pLng = Number(requestData.pickup_lng || requestData.pickupLng);

    const finalLat = isNaN(pLat) ? 13.0418 : pLat;
    const finalLng = isNaN(pLng) ? 80.2341 : pLng;

    console.log(`DEBUG: Using Rider Coordinates: (${finalLat}, ${finalLng})`);

    try {
        console.log('Searching for drivers with role=driver, is_online=true, is_available=true');
        // Find nearby available drivers
        const potentialDriversResult = await pool.query(
            "SELECT id, phone_number, current_lat, current_lng, is_online, is_available FROM users WHERE role = 'driver'"
        );
        const potentialDrivers = potentialDriversResult.rows;
        console.log('DEBUG: Total drivers found in DB (before filtering):', potentialDrivers.length);
        if (potentialDrivers.length > 0) {
            console.log('DEBUG: First driver sample:', potentialDrivers[0]);
        }

        const nearbyDrivers = potentialDrivers.map(driver => {
            const dLat = parseFloat(driver.current_lat);
            const dLng = parseFloat(driver.current_lng);

            console.log(`Calculating: Rider(${finalLat}, ${finalLng}) to Driver(${dLat}, ${dLng})`);

            const distance = calculateDistance(finalLat, finalLng, dLat, dLng);
            console.log(`Checking Driver ${driver.id}: Distance is ${distance}km against Radius ${SEARCH_RADIUS_KM}km`);
            return { driverId: driver.id, distance };
        }).filter(d => d.distance <= SEARCH_RADIUS_KM).sort((a, b) => a.distance - b.distance);

        if (nearbyDrivers.length === 0) {
            console.log('CRITICAL: 0 drivers found in Database!');
            socket.emit('ride-status', { message: 'No nearby drivers found' });
            return;
        }

        // Create the RideRequest record
        const insertQuery = `
            INSERT INTO ride_requests 
            ("riderId", pickup_lat, pickup_lng, drop_lat, drop_lng, status, driver_sequence, status_logs)
            VALUES ($1, $2, $3, $4, $5, 'pending', $6::jsonb, '[]'::jsonb) 
            RETURNING id
        `;
        const insertResult = await pool.query(insertQuery, [
            riderId,
            finalLat,
            finalLng,
            drop_lat,
            drop_lng,
            JSON.stringify(nearbyDrivers)
        ]);

        const rideRequest = insertResult.rows[0];

        socket.emit('ride-status', { message: 'Finding a driver...', rideId: rideRequest.id });

        // Start the dispatch sequence
        notifyNextDriver(io, rideRequest.id);

    } catch (error) {
        console.error('Error requesting ride:', error);
        socket.emit('ride-error', { message: 'Internal server error' });
    }
};

const handleAcceptRide = async (io, socket, data) => {
    const { rideId, driverId } = data;

    try {
        const rideRequestResult = await pool.query('SELECT * FROM ride_requests WHERE id = $1', [rideId]);
        if (rideRequestResult.rows.length === 0) return;

        const rideRequest = rideRequestResult.rows[0];

        // Ensure this driver is the currently assigned one and ride is still pending
        if (rideRequest.status !== 'pending' || rideRequest.assignedDriverId !== driverId) {
            socket.emit('ride-error', { message: 'Ride no longer available' });
            return;
        }

        // Clear the timeout
        if (rideTimeouts[rideId]) {
            clearTimeout(rideTimeouts[rideId]);
            delete rideTimeouts[rideId];
        }

        // Update Logs & Status
        let currentLogs = rideRequest.status_logs || [];
        if (typeof currentLogs === 'string') currentLogs = JSON.parse(currentLogs);

        currentLogs.push({ driverId, status: 'accepted', time: new Date() });

        await pool.query(
            "UPDATE ride_requests SET status = 'accepted', status_logs = $1::jsonb WHERE id = $2",
            [JSON.stringify(currentLogs), rideId]
        );

        // Update driver status
        await pool.query("UPDATE users SET is_available = false WHERE id = $1", [driverId]);

        // Notify rider
        // Assuming rider is in a generic room or we use their socket.id if known
        io.to(`rider_${rideRequest.riderId}`).emit('ride-accepted', { driverId, rideId });
        socket.emit('ride-status', { message: 'Ride successfully accepted' });

    } catch (error) {
        console.error('Error accepting ride:', error);
    }
};

const handleRejectRide = async (io, socket, data) => {
    const { rideId, driverId } = data;

    try {
        const rideRequestResult = await pool.query('SELECT * FROM ride_requests WHERE id = $1', [rideId]);
        if (rideRequestResult.rows.length === 0) return;

        const rideRequest = rideRequestResult.rows[0];

        if (rideRequest.status !== 'pending' || rideRequest.assignedDriverId !== driverId) {
            return; // Ignore invalid rejections silently
        }

        // Clear the timeout
        if (rideTimeouts[rideId]) {
            clearTimeout(rideTimeouts[rideId]);
            delete rideTimeouts[rideId];
        }

        // Log rejection
        let currentLogs = rideRequest.status_logs || [];
        if (typeof currentLogs === 'string') currentLogs = JSON.parse(currentLogs);

        currentLogs.push({ driverId, status: 'rejected', time: new Date() });

        await pool.query(
            "UPDATE ride_requests SET status_logs = $1::jsonb WHERE id = $2",
            [JSON.stringify(currentLogs), rideId]
        );

        // Notify next driver
        notifyNextDriver(io, rideId);

    } catch (error) {
        console.error('Error rejecting ride:', error);
    }
};

module.exports = {
    handleRequestRide,
    handleAcceptRide,
    handleRejectRide
};
